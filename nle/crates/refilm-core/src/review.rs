//! An uncommitted proposal lives alongside the undo stack. It is deliberately
//! absent from Project, so neither save nor export can leak an unapproved cut.
use crate::{new_id, Command, CommandOrigin, CoreError, Project, ProjectStore};
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Default, Serialize)]
pub struct ReviewState {
    pub automatic: bool,
    pub pending: Option<Proposal>,
    /// How the most recent proposal ended, so the agent that sent it can move on.
    pub last_outcome: Option<ReviewOutcome>,
}

#[derive(Clone, Serialize)]
pub struct ReviewOutcome {
    pub id: String,
    pub accepted: bool,
    pub revision: u64,
}

#[derive(Serialize)]
pub struct Proposal {
    pub id: String,
    pub client: String,
    pub summary: String,
    pub changes: Vec<String>,
    pub base_revision: u64,
    pub preview: Project,
}

fn inspect(command: &Command, changes: &mut Vec<String>) -> Result<(), CoreError> {
    match command {
        Command::Batch { commands, .. } => {
            for item in commands {
                inspect(item, changes)?;
            }
        }
        Command::SetTrackFlags {
            locked: Some(_), ..
        } => {
            return Err(CoreError::InvalidOperation(
                "Only the editor can lock or unlock tracks".into(),
            ))
        }
        Command::SetSelection { .. } | Command::SetPlayhead { .. } => {
            return Err(CoreError::InvalidOperation(
                "Leave playback and selection to the editor".into(),
            ))
        }
        _ => changes.push(command.summary()),
    }
    Ok(())
}

impl ProjectStore {
    /// Stage against an explicit revision or commit as a single undoable edit.
    /// Run under the same mutex as GUI dispatch and project replacement.
    pub fn submit_edit(
        &mut self,
        command: Command,
        client: String,
        revision: Option<u64>,
    ) -> Result<Value, CoreError> {
        let base_revision = self.project().revision;
        if revision.is_some_and(|rev| rev != base_revision) {
            return Err(CoreError::InvalidOperation(
                "Timeline changed. Read its current revision and try again.".into(),
            ));
        }
        let mut changes = Vec::new();
        inspect(&command, &mut changes)?;
        if changes.is_empty() || changes.len() > 500 {
            return Err(CoreError::InvalidOperation(
                "Send 1 to 500 edits in a batch".into(),
            ));
        }
        if self.review.pending.is_some() {
            return Err(CoreError::InvalidOperation(
                "Another edit awaits review. Send related edits in one batch.".into(),
            ));
        }
        if self.review.automatic {
            let result = self.dispatch(command, CommandOrigin::AiAgent)?;
            return Ok(
                json!({"status":"applied","revision":result.revision,"created_ids":result.created_ids}),
            );
        }

        let mut draft = Self::new(self.project().clone());
        let result = draft.dispatch(command, CommandOrigin::AiAgent)?;
        let id = new_id("review");
        let response = json!({
            "status":"awaiting_review","id":id,"revision":base_revision,
            "created_ids":result.created_ids, "changes":changes.len()
        });
        self.review.pending = Some(Proposal {
            id,
            client,
            changes,
            base_revision,
            summary: result.summary,
            preview: draft.project,
        });
        Ok(response)
    }

    pub fn resolve_edit(&mut self, id: &str, accept: bool) -> Result<(), CoreError> {
        let draft = self
            .review
            .pending
            .as_ref()
            .filter(|p| p.id == id)
            .ok_or_else(|| CoreError::InvalidOperation("This edit is no longer pending".into()))?;
        if accept && self.project().revision != draft.base_revision {
            return Err(CoreError::InvalidOperation(
                "The timeline has changed. Dismiss this preview and request a new edit.".into(),
            ));
        }
        let mut draft = self.review.pending.take().unwrap();
        if accept {
            // Playback and selection may have changed while inspecting the preview.
            draft.preview.playhead_us = self.project().playhead_us.min(draft.preview.duration_us());
            draft.preview.selected_clip_ids = self
                .project()
                .selected_clip_ids
                .iter()
                .filter(|id| draft.preview.find_clip(id).is_some())
                .cloned()
                .collect();
            self.commit_review(
                draft.preview,
                format!("{} · {}", draft.client, draft.summary),
            );
        }
        self.review.last_outcome = Some(ReviewOutcome {
            id: id.to_owned(),
            accepted: accept,
            revision: self.project().revision,
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Clip, US_PER_SEC};

    fn store() -> ProjectStore {
        let mut p = Project::new("first cut");
        p.tracks[0]
            .clips
            .push(Clip::new("title", "intro", 0, 0, 4 * US_PER_SEC));
        ProjectStore::new(p)
    }
    fn batch(s: &ProjectStore) -> Command {
        Command::Batch {
            label: "Rough cut".to_string(),
            commands: vec![
                Command::SplitClip {
                    clip_id: s.project().tracks[0].clips[0].id.clone(),
                    at_timeline_us: US_PER_SEC,
                },
                Command::AddMarker {
                    time_us: US_PER_SEC,
                    label: "beat".to_string(),
                    color: None,
                },
            ],
        }
    }

    #[test]
    fn exact_preview_only_publishes_on_accept_and_undo_is_atomic() {
        let mut s = store();
        let out = s.submit_edit(batch(&s), "Codex".into(), Some(0)).unwrap();
        assert_eq!(out["status"], "awaiting_review");
        assert_eq!(s.project().tracks[0].clips.len(), 1);
        assert!(s.project().markers.is_empty() && !s.can_undo());
        assert!(s.submit_edit(batch(&s), "other".into(), None).is_err());
        let preview_id = s.review.pending.as_ref().unwrap().preview.tracks[0].clips[1]
            .id
            .clone();
        s.dispatch(
            Command::SetPlayhead {
                time_us: 2 * US_PER_SEC,
            },
            CommandOrigin::Gui,
        )
        .unwrap();
        s.resolve_edit(out["id"].as_str().unwrap(), true).unwrap();
        assert_eq!(s.project().tracks[0].clips[1].id, preview_id);
        assert_eq!(s.project().playhead_us, 2 * US_PER_SEC);
        assert_eq!(s.activity()[0].origin, CommandOrigin::AiAgent);
        s.undo(CommandOrigin::Gui).unwrap();
        assert_eq!(s.project().tracks[0].clips.len(), 1);
        assert!(s.project().markers.is_empty() && !s.can_undo());
    }

    #[test]
    fn stale_preview_never_overwrites_a_manual_edit() {
        let mut s = store();
        let out = s.submit_edit(batch(&s), "Claude".into(), None).unwrap();
        let id = out["id"].as_str().unwrap();
        s.dispatch(
            Command::UpdateProjectSettings {
                name: Some("new name".into()),
                settings: None,
            },
            CommandOrigin::Gui,
        )
        .unwrap();
        assert!(s.resolve_edit(id, true).is_err());
        s.resolve_edit(id, false).unwrap();
        assert_eq!(s.project().name, "new name");
        assert!(s.submit_edit(batch(&s), "Claude".into(), Some(0)).is_err());
    }

    #[test]
    fn automatic_requires_opt_in_and_respects_locked_tracks() {
        let mut s = store();
        s.review.automatic = true;
        let out = s.submit_edit(batch(&s), "auto".into(), None).unwrap();
        assert_eq!(out["status"], "applied");
        s.undo(CommandOrigin::Gui).unwrap();
        assert!(!s.can_undo());
        let track = &s.project().tracks[0];
        let id = track.clips[0].id.clone();
        s.dispatch(
            Command::SetTrackFlags {
                track_id: track.id.clone(),
                locked: Some(true),
                muted: None,
                solo: None,
                visible: None,
            },
            CommandOrigin::Gui,
        )
        .unwrap();
        let update = Command::SetClipEnabled {
            clip_id: id,
            enabled: false,
        };
        assert!(s.submit_edit(update, "auto".into(), None).is_err());
        assert!(s.project().tracks[0].clips[0].enabled);
    }
}
