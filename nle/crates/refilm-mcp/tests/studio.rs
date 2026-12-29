//! Exercise the installed stdio protocol and a private editor socket together.
//! No model, account, application data or system-wide editor service is needed.
use refilm_core::{new_id, Project, ProjectStore};
use refilm_engine::{Compositor, ExportOptions, FrameDecoder};
use refilm_ipc::{serve_unix, LiveSession, PlaybackAction, PlaybackState, StudioHost, ViewRequest};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::{atomic::Ordering, Arc, Mutex},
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

/// Stands in for the desktop window and records what it was asked to do.
#[derive(Default)]
struct FakeDesktop {
    seen: Mutex<Vec<String>>,
    cancelled: Mutex<Vec<String>>,
}
impl StudioHost for FakeDesktop {
    fn playback(&self, _: &Project, action: &PlaybackAction) -> anyhow::Result<PlaybackState> {
        self.seen.lock().unwrap().push(format!("{action:?}"));
        let time_us = match action {
            PlaybackAction::Seek { time_us } => *time_us,
            _ => 0,
        };
        Ok(PlaybackState {
            time_us,
            playing: false,
            rate: 0.,
            loop_enabled: false,
        })
    }
    fn show(&self, view: &ViewRequest) -> anyhow::Result<()> {
        self.seen
            .lock()
            .unwrap()
            .push(format!("{:?}", view.workspace));
        Ok(())
    }
    fn export(&self, _: Project, path: String, _: ExportOptions) -> anyhow::Result<Value> {
        Ok(json!({"id":"exp_1","status":"queued","output_path":path}))
    }
    fn exports(&self) -> Vec<Value> {
        vec![
            json!({"id":"exp_1","status":"rendering"}),
            json!({"id":"person","status":"queued"}),
        ]
    }
    fn cancel_export(&self, id: &str) -> bool {
        self.cancelled.lock().unwrap().push(id.into());
        true
    }
}

fn body(result: &Value) -> Value {
    assert_ne!(result["isError"], true, "{result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn agents_drive_the_editor_and_wait_for_approval() {
    let mut project = Project::new("Agent QA");
    for i in 0..3 {
        project.tracks[0].clips.push(refilm_core::Clip::new(
            "missing",
            format!("Shot {i}"),
            i * 2_000_000,
            0,
            2_000_000,
        ));
    }
    let clip = project.tracks[0].clips[1].id.clone();
    let session = Arc::new(LiveSession::new(
        ProjectStore::new(project),
        Arc::new(Compositor::new(Arc::new(FrameDecoder::new(4)))),
        None,
    ));
    let desktop = Arc::new(FakeDesktop::default());
    session.set_host(desktop.clone());
    let mut c = Client::start(session.clone()).await;
    let hello = c
        .request("initialize", json!({"clientInfo":{"name":"Agent"}}))
        .await;
    assert!(hello["instructions"].as_str().unwrap().contains("revision"));

    // Every advertised tool must be understood by the dispatcher.
    let tools = c.request("tools/list", json!({})).await;
    for t in tools["tools"].as_array().unwrap() {
        let name = t["name"].as_str().unwrap();
        if name == "wait_for_review" {
            continue;
        }
        let out = c.tool(name, json!({})).await.to_string();
        assert!(!out.contains("Unknown tool"), "{name}: {out}");
    }
    desktop.seen.lock().unwrap().clear();

    // Showing the work never touches the cut.
    let state = c.read(json!({})).await;
    let now = body(
        &c.tool("playback", json!({"action":"seek","timecode":"2.5s"}))
            .await,
    );
    assert_eq!(now["time_us"], 2_500_000);
    let shown = c
        .tool(
            "set_view",
            json!({"workspace":"color","select_clip_ids":[clip]}),
        )
        .await;
    assert_eq!(body(&shown)["selected"][0], clip.as_str());
    assert_eq!(
        c.tool("set_view", json!({"select_clip_ids":["nope"]}))
            .await["isError"],
        true
    );
    assert_eq!(
        c.tool("set_view", json!({"wrkspace":"color"})).await["isError"],
        true
    );
    assert_eq!(
        *desktop.seen.lock().unwrap(),
        ["Seek { time_us: 2500000 }", "Some(Color)"]
    );
    {
        let store = session.store.lock().unwrap();
        assert_eq!(store.project().playhead_us, 2_500_000);
        assert_eq!(
            store.project().revision,
            state["revision"].as_u64().unwrap()
        );
        assert!(!store.can_undo());
    }

    let sheet = c.tool("capture_contact_sheet", json!({})).await;
    assert_eq!(sheet["content"][1]["mimeType"], "image/png");
    assert_eq!(
        body(&sheet)["times_us"],
        json!([1_000_000, 3_000_000, 5_000_000])
    );
    assert!(!sheet["content"][0].to_string().contains("png_base64"));
    assert_eq!(
        body(&c.tool("measure_frame", json!({"timecode":"1s"})).await)["time_us"],
        1_000_000
    );
    let docs = c
        .tool("describe_edits", json!({"names":["split_clip"]}))
        .await;
    assert_eq!(body(&docs)["commands"][0]["example"]["type"], "split_clip");

    // A waiting call does not block other tools, and ends on the decision.
    let edit = body(
        &c.tool(
            "set_clip_properties",
            json!({"project_id":state["id"],"revision":state["revision"],"clip_ids":[clip],
                "transform":{"scale_x":1.5,"scale_y":1.5}}),
        )
        .await,
    );
    assert_eq!(edit["status"], "awaiting_review");
    let wait = json!({"jsonrpc":"2.0","id":"wait","method":"tools/call",
        "params":{"name":"wait_for_review","arguments":{"id":edit["id"],"timeout_s":6}}});
    c.input
        .write_all(format!("{wait}\n").as_bytes())
        .await
        .unwrap();
    c.read(json!({"clip_id":clip})).await;
    session
        .resolve_edit(edit["id"].as_str().unwrap(), true)
        .unwrap();
    let line = timeout(Duration::from_secs(3), c.output.next_line()).await;
    let done: Value = serde_json::from_str(&line.unwrap().unwrap().unwrap()).unwrap();
    assert_eq!(done["id"], "wait");
    assert_eq!(body(&done["result"])["status"], "applied");
    assert_eq!(body(&done["result"])["revision"], 1);

    // Exports are queued with permission, and only the agent's own can be cancelled.
    let path = c.file.with_extension("mp4");
    let export = json!({"output_path":path});
    assert_eq!(
        c.tool("export_video", export.clone()).await["isError"],
        true
    );
    session.store.lock().unwrap().review.automatic = true;
    assert_eq!(body(&c.tool("export_video", export).await)["id"], "exp_1");
    let relative = c
        .tool("export_video", json!({"output_path":"film.mp4"}))
        .await;
    assert_eq!(relative["isError"], true);
    let theirs = json!({"job_id":"person","cancel":true});
    assert_eq!(c.tool("export_status", theirs).await["isError"], true);
    c.tool("export_status", json!({"job_id":"exp_1","cancel":true}))
        .await;
    assert_eq!(*desktop.cancelled.lock().unwrap(), ["exp_1"]);

    let calls = session.recent_calls();
    assert!(calls.iter().all(|call| call.client == "Agent"));
    assert!(calls.iter().any(|call| call.tool == "set_view" && !call.ok));
    c.process.kill().await.unwrap();
}
