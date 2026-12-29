use super::*;
use anyhow::{bail, ensure};
use refilm_core::{MediaKind, TrackKind};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Clone, Default)]
pub struct LastRequest {
    pub client: String,
    pub time_ms: u64,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default)]
pub struct StateQuery {
    #[serde(default)]
    pub full: bool,
    pub clip_id: Option<String>,
    pub transcript_asset_id: Option<String>,
    pub project_id: Option<String>,
    pub if_revision: Option<u64>,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
}

/// Restrict normal reads to the information needed for making cuts. Expensive
/// clip properties, transcripts and filesystem paths are opt-in.
pub fn compact_state(store: &ProjectStore, query: StateQuery) -> anyhow::Result<Value> {
    let project = store.project();
    let pending = store.review.pending.as_ref().map(|p| &p.id);
    if query.full {
        return Ok(serde_json::to_value(project)?);
    }
    if let Some(id) = query.clip_id {
        let (track, clip) = project
            .find_clip(&id)
            .ok_or_else(|| anyhow::anyhow!("Unknown clip"))?;
        return Ok(
            json!({"id":project.id,"revision":project.revision,"track":track.id,"clip":clip}),
        );
    }
    let offset = query.offset.unwrap_or(0);
    let limit = query.limit.unwrap_or(60).clamp(1, 200);
    let mode = if store.review.automatic {
        "automatic"
    } else {
        "review"
    };
    if let Some(asset) = query.transcript_asset_id {
        ensure!(
            project.find_asset(&asset).is_some(),
            "Unknown transcript source"
        );
        let mut segments = project
            .transcripts
            .iter()
            .filter(|s| s.asset_id.as_deref() == Some(&asset))
            .skip(offset);
        let rows: Vec<_> = segments
            .by_ref()
            .take(limit)
            .map(|s| json!([s.start_us, s.end_us, s.speaker, s.text]))
            .collect();
        let next = segments.next().map(|_| offset + rows.len());
        return Ok(
            json!({"id":project.id,"revision":project.revision,"asset":asset,"columns":"start_us,end_us,speaker,text","rows":rows,"next_offset":next}),
        );
    }
    if offset == 0
        && query.project_id.as_deref() == Some(project.id.as_str())
        && query.if_revision == Some(project.revision)
    {
        return Ok(
            json!({"id":project.id,"revision":project.revision,"unchanged":true,
            "pending":pending,"mode":mode,"playhead_us":project.playhead_us,"selected":project.selected_clip_ids}),
        );
    }
    let tracks: Vec<_> = project
        .tracks
        .iter()
        .map(|t| json!([t.id, t.name, t.kind, t.locked, t.clips.len()]))
        .collect();
    let mut items = project
        .assets
        .iter()
        .map(|a| json!(["media", a.id, a.name, a.kind, a.duration_us]))
        .chain(project.tracks.iter().flat_map(|t| {
            t.clips.iter().map(move |c| {
                json!([
                    "clip",
                    c.id,
                    t.id,
                    c.asset_id,
                    c.timeline_start_us,
                    c.duration_us,
                    c.source_in_us,
                    c.speed,
                    c.text
                        .as_deref()
                        .map(|s| s.chars().take(120).collect::<String>())
                ])
            })
        }))
        .skip(offset);
    let rows: Vec<_> = items.by_ref().take(limit).collect();
    let next = items.next().map(|_| offset + rows.len());
    Ok(json!({
        "project":project.name, "id":project.id, "revision":project.revision,
        "mode":mode,
        "pending":pending, "settings":project.settings, "duration_us":project.duration_us(),
        "playhead_us":project.playhead_us, "selected":project.selected_clip_ids,
        "columns":"track:id,name,kind,locked,count; media:id,name,kind,duration; clip:id,track,asset,start,duration,in,speed,text. Times in us.",
        "tracks":tracks, "rows":rows, "next_offset":next
    }))
}

impl LiveSession {
    pub fn with_review_callback(mut self, callback: impl Fn() + Send + Sync + 'static) -> Self {
        self.on_review = Some(Arc::new(callback));
        self
    }

    /// Called once per tool call, after it finishes.
    pub fn with_call_callback(
        mut self,
        callback: impl Fn(&AgentCall) + Send + Sync + 'static,
    ) -> Self {
        self.on_call = Some(Arc::new(callback));
        self
    }

    pub(crate) fn signal_review(&self) {
        // Taking the lock closes the gap between a waiter's check and its wait.
        drop(self.review_signal.0.lock().unwrap());
        self.review_signal.1.notify_all();
        if let Some(cb) = &self.on_review {
            cb();
        }
    }

    pub(crate) fn record_request(&self, client: String) {
        let time_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        *self.last_request.lock().unwrap() = LastRequest { client, time_ms };
    }

    pub fn submit_edit(
        &self,
        command: Command,
        client: String,
        revision: Option<u64>,
    ) -> anyhow::Result<Value> {
        self.submit_for_project(command, client, revision, None)
    }

    pub fn submit_for_project(
        &self,
        command: Command,
        client: String,
        revision: Option<u64>,
        project_id: Option<&str>,
    ) -> anyhow::Result<Value> {
        let mut store = self.store.lock().unwrap();
        ensure!(
            project_id.is_none_or(|id| id == store.project().id),
            "Project changed. Read the timeline again."
        );
        let result = store.submit_edit(command, client, revision)?;
        let project = store.review.automatic.then(|| store.project().clone());
        drop(store);
        self.signal_review();
        if let Some(snap) = project {
            self.notify(&snap);
        }
        Ok(result)
    }

    pub fn resolve_edit(&self, id: &str, accept: bool) -> anyhow::Result<Project> {
        let mut store = self.store.lock().unwrap();
        store.resolve_edit(id, accept)?;
        let project = store.project().clone();
        drop(store);
        if accept {
            self.notify(&project);
        }
        self.signal_review();
        Ok(project)
    }

    pub fn submit_media(
        &self,
        path: &str,
        client: String,
        track_id: Option<String>,
        start_us: Option<i64>,
        revision: Option<u64>,
        project_id: Option<&str>,
    ) -> anyhow::Result<Value> {
        ensure!(Path::new(path).is_file(), "Choose a local media file");
        let asset = probe_media(path)?;
        let id = asset.id.clone();
        let kind = asset.kind;
        let mut commands = vec![Command::ImportMedia { asset }];
        if let Some(track_id) = track_id {
            let store = self.store.lock().unwrap();
            let project = store.project();
            let track = project
                .find_track(&track_id)
                .ok_or_else(|| anyhow::anyhow!("Unknown track"))?;
            if track.kind == TrackKind::Subtitle
                || (track.kind == TrackKind::Video && kind == MediaKind::Audio)
            {
                bail!("Choose a compatible track")
            }
            let start = start_us.unwrap_or_else(|| {
                track
                    .clips
                    .iter()
                    .map(|c| c.timeline_end_us())
                    .max()
                    .unwrap_or_default()
            });
            commands.push(Command::InsertClip {
                track_id,
                asset_id: id.clone(),
                timeline_start_us: start,
                source_in_us: None,
                duration_us: None,
                ripple: true,
            });
        }
        let mut result = self.submit_for_project(
            Command::Batch {
                label: if commands.len() > 1 {
                    "Import and insert media"
                } else {
                    "Import media"
                }
                .into(),
                commands,
            },
            client,
            revision,
            project_id,
        )?;
        result["asset_id"] = json!(id);
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compact_reads_page_and_skip_private_paths() {
        let mut project = Project::new("Editing");
        for i in 0..30 {
            project.tracks[0].clips.push(refilm_core::Clip::new(
                "title",
                "Example",
                i * 500000,
                0,
                500000,
            ));
        }
        let store = ProjectStore::new(project);
        let small = compact_state(&store, StateQuery::default()).unwrap();
        let full = compact_state(
            &store,
            StateQuery {
                full: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(small.to_string().len() * 5 < full.to_string().len());
        let page = compact_state(
            &store,
            StateQuery {
                offset: Some(5),
                limit: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page["rows"].as_array().unwrap().len(), 2);
        assert_eq!(page["next_offset"], 7);
        assert_eq!(page["rows"][0][4], 2_500_000);
    }
}
