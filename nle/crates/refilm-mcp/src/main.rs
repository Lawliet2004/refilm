//! MCP over stdio for a running ReFilm Studio. Tool calls run concurrently, so an
//! agent can wait for a review and keep reading frames at the same time.
mod call;

use call::call_tool;
use refilm_ipc::{tool_definitions, INSTRUCTIONS};
use serde_json::{json, Value};
use tokio::{
    io::{self, AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
    task::JoinSet,
};

const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

fn reply(id: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":result})
}
fn failure(id: &Value, code: i32, message: String) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn handshake(id: &Value, params: &Value) -> Value {
    let protocol = params["protocolVersion"]
        .as_str()
        .filter(|v| VERSIONS.contains(v))
        .unwrap_or(VERSIONS[0]);
    reply(
        id,
        json!({
            "protocolVersion": protocol,
            "capabilities": {"tools": {}},
            "serverInfo": {"name":"refilm-studio","title":"ReFilm Studio","version":env!("CARGO_PKG_VERSION")},
            "instructions": INSTRUCTIONS
        }),
    )
}

async fn run_tool(id: Value, params: Value, client: String) -> Value {
    let name = params["name"].as_str().unwrap_or_default();
    let args = match &params["arguments"] {
        Value::Null => json!({}),
        other => other.clone(),
    };
    let result = call_tool(name, &args, &client).await.unwrap_or_else(
        |e| json!({"isError":true,"content":[{"type":"text","text":format!("Error: {e:#}")}]}),
    );
    reply(&id, result)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    match std::env::args().nth(1).as_deref() {
        None => {}
        Some("--version" | "-V") => {
            println!("refilm-mcp {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Some("--tools") => {
            for t in tool_definitions() {
                println!(
                    "{:<24}{}",
                    t["name"].as_str().unwrap_or_default(),
                    t["title"].as_str().unwrap_or_default()
                );
            }
            return Ok(());
        }
        Some(_) => {
            println!("Controls a running ReFilm Studio over MCP (stdio).\n\nUsage: refilm-mcp [--tools | --version]\n\nREFILM_IPC_SOCKET selects the editor socket.");
            return Ok(());
        }
    }

    let (out, mut replies) = mpsc::unbounded_channel::<Value>();
    let writer = tokio::spawn(async move {
        let mut stdout = io::stdout();
        while let Some(message) = replies.recv().await {
            let line = format!("{message}\n");
            if stdout.write_all(line.as_bytes()).await.is_err() || stdout.flush().await.is_err() {
                break;
            }
        }
    });

    let mut lines = BufReader::new(io::stdin()).lines();
    let mut calls = JoinSet::new();
    let mut client = String::from("MCP");
    while let Some(line) = lines.next_line().await? {
        while calls.try_join_next().is_some() {}
        if line.trim().is_empty() {
            continue;
        }
        let Ok(mut request) = serde_json::from_str::<Value>(&line) else {
            let _ = out.send(failure(&Value::Null, -32700, "Invalid JSON".into()));
            continue;
        };
        // Notifications have no id and expect no response.
        let Some(id) = request.get("id").cloned() else {
            continue;
        };
        let params = request["params"].take();
        let message = match request["method"].as_str().unwrap_or_default() {
            "ping" => reply(&id, json!({})),
            "initialize" => {
                if let Some(name) = params["clientInfo"]["name"].as_str() {
                    client = name.chars().filter(|c| !c.is_control()).take(64).collect();
                }
                handshake(&id, &params)
            }
            "tools/list" => reply(&id, json!({"tools":tool_definitions()})),
            "tools/call" => {
                let (out, client) = (out.clone(), client.clone());
                calls.spawn(async move {
                    let _ = out.send(run_tool(id, params, client).await);
                });
                continue;
            }
            other => failure(&id, -32601, format!("Method not found: {other}")),
        };
        let _ = out.send(message);
    }
    // Finish calls already accepted before the client closed its end.
    while calls.join_next().await.is_some() {}
    drop(out);
    let _ = writer.await;
    Ok(())
}
