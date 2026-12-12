//! Exercise the installed stdio protocol and a private editor socket together.
//! No model, account, application data or system-wide editor service is needed.
use refilm_core::{new_id, Project, ProjectStore};
use refilm_engine::{Compositor, FrameDecoder};
use refilm_ipc::{serve_unix, LiveSession};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

struct Client {
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    process: Child,
    file: PathBuf,
    id: u32,
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.file);
    }
}

impl Client {
    async fn start(session: Arc<LiveSession>) -> Self {
        let file = std::env::temp_dir().join(new_id("refilm-mcp"));
        tokio::spawn(serve_unix(session.clone(), file.clone()));
        timeout(Duration::from_secs(4), async {
            while !session.listening.load(Ordering::Acquire) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let mut process = Command::new(env!("CARGO_BIN_EXE_refilm-mcp"))
            .env("REFILM_IPC_SOCKET", &file)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let input = process.stdin.take().unwrap();
        let output = BufReader::new(process.stdout.take().unwrap()).lines();
        Self {
            input,
            output,
            process,
            file,
            id: 0,
        }
    }
    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        let msg = json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params});
        self.input
            .write_all(format!("{msg}\n").as_bytes())
            .await
            .unwrap();
        let line = timeout(Duration::from_secs(6), self.output.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let response: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(response["id"], self.id);
        response["result"].clone()
    }
    async fn tool(&mut self, name: &str, arguments: Value) -> Value {
        self.request("tools/call", json!({"name":name,"arguments":arguments}))
            .await
    }
    async fn read(&mut self, arguments: Value) -> Value {
        let res = self.tool("get_timeline_state", arguments).await;
        serde_json::from_str(res["content"][0]["text"].as_str().unwrap()).unwrap()
    }
}

#[tokio::test]
async fn review_is_private_and_automation_is_explicit() {
    let mut project = Project::new("Studio QA");
    project.assets.push(
        serde_json::from_value(json!({
            "id":"voice","path":"/private/interview.wav","name":"interview.wav","kind":"audio",
            "width":0,"height":0,"duration_us":9000000,"fps":0,"has_audio":true,"sample_rate":48000
        }))
        .unwrap(),
    );
    for i in 0..3 {
        project.transcripts.push(
            serde_json::from_value(json!({
              "id":format!("take-{i}"),"asset_id":"voice","speaker":"Guide","start_us":i*1000000,
              "end_us":(i+1)*1000000,"text":format!("Line {i}")
            }))
            .unwrap(),
        );
    }
    let session = Arc::new(LiveSession::new(
        ProjectStore::new(project),
        Arc::new(Compositor::new(Arc::new(FrameDecoder::new(4)))),
        None,
    ));
    let mut client = Client::start(session.clone()).await;
    let hello = client
        .request(
            "initialize",
            json!({"protocolVersion":"2025-06-18","clientInfo":{"name":"ReFilm test"}}),
        )
        .await;
    assert_eq!(hello["protocolVersion"], "2025-06-18");
    let tools = client.request("tools/list", json!({})).await;
    assert!(tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "dispatch_edit"));
    let state = client.read(json!({})).await;
    assert_eq!(state["mode"], "review");
    assert!(!state.to_string().contains("/private/"));
    assert!(!state.to_string().contains("Line 0"));
    let transcript = client
        .read(json!({"transcript_asset_id":"voice","limit":1,"offset":1}))
        .await;
    assert_eq!(transcript["rows"][0][3], "Line 1");
    assert_eq!(transcript["next_offset"], 2);
    let command = json!({"type":"update_project_settings","name":"Mountain Sunrise"});
    let edit = json!({"revision":state["revision"],"project_id":state["id"],"command":command});
    let result = client.tool("dispatch_edit", edit.clone()).await;
    assert!(result.to_string().contains("awaiting_review"), "{result}");
    let refresh = client
        .read(json!({"if_revision":state["revision"],"project_id":state["id"]}))
        .await;
    assert_eq!(refresh["unchanged"], true);
    assert!(refresh.get("rows").is_none());
    assert!(refresh["pending"].is_string());
    assert_eq!(session.store.lock().unwrap().project().name, "Studio QA");
    let file = client.file.with_extension("mp4");
    let refused = client
        .tool("export_video", json!({"output_path":file}))
        .await;
    assert_eq!(refused["isError"], true);
    assert!(!file.exists());
    assert_eq!(client.tool("undo", json!({})).await["isError"], true);
    assert_eq!(
        client.tool("dispatch_edit", edit.clone()).await["isError"],
        true
    );
    let accepted = session
        .resolve_edit(refresh["pending"].as_str().unwrap(), true)
        .unwrap();
    assert_eq!(accepted.name, "Mountain Sunrise");
    assert_eq!(accepted.revision, 1);
    session.store.lock().unwrap().review.automatic = true;
    assert_eq!(client.tool("dispatch_edit", edit).await["isError"], true);
    let command = json!({"type":"update_project_settings","name":"Final cut"});
    let wrong_project = json!({"revision":1,"project_id":"closed","command":command});
    assert_eq!(
        client.tool("dispatch_edit", wrong_project).await["isError"],
        true
    );
    let auto = client
        .tool(
            "dispatch_edit",
            json!({"revision":1,"project_id":state["id"],"command":command}),
        )
        .await;
    assert!(auto.to_string().contains("applied"));
    assert_eq!(session.store.lock().unwrap().project().name, "Final cut");
    let _ = client.tool("undo", json!({})).await;
    assert_eq!(
        session.store.lock().unwrap().project().name,
        "Mountain Sunrise"
    );
    assert_eq!(session.last_request.lock().unwrap().client, "ReFilm test");
    client.process.kill().await.unwrap();
}
