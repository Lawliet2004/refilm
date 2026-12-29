//! Pixel checks on flat colours, on the graphics card and on the fallback.
use refilm_core::*;
use refilm_engine::{Compositor, FrameDecoder};
use serde_json::{json, Value};
use std::sync::Arc;

const S: TimeUs = US_PER_SEC;

struct Scene {
    project: Project,
    dir: std::path::PathBuf,
}
impl Drop for Scene {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
impl Scene {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(new_id("refilm-compositing"));
        std::fs::create_dir(&dir).unwrap();
        Self {
            project: Project::new("Pixels"),
            dir,
        }
    }
    /// A two-second still on track `track`, starting at `start` seconds.
    fn still(&mut self, track: usize, start: i64, rgb: [u8; 3]) -> &mut Clip {
        let id = new_id("ast");
        let path = self.dir.join(format!("{id}.png"));
        image::RgbImage::from_pixel(64, 36, image::Rgb(rgb))
            .save(&path)
            .unwrap();
        self.project.assets.push(
            serde_json::from_value(
                json!({"id":id,"name":"flat.png","path":path,"kind":"image","duration_us":5*S,
                "width":64,"height":36,"fps":0.0,"has_audio":false,"sample_rate":0}),
            )
            .unwrap(),
        );
        self.push(track, Clip::new(&id, "flat", start * S, 0, 2 * S))
    }
    fn push(&mut self, track: usize, clip: Clip) -> &mut Clip {
        let clips = &mut self.project.tracks[track].clips;
        clips.push(clip);
        clips.last_mut().unwrap()
    }
}
fn compositors() -> Vec<(&'static str, Compositor)> {
    let make = || Compositor::new(Arc::new(FrameDecoder::with_budget_mb(16, 32)));
    let cpu = make();
    cpu.switch_gpu_adapter(Some("cpu"));
    let gpu = make();
    let mut out = vec![("cpu", cpu)];
    if gpu.is_gpu_accelerated() {
        out.push(("gpu", gpu));
    }
    out
}
fn center(c: &Compositor, p: &Project, us: TimeUs) -> [u8; 3] {
    let f = c.render_frame(p, us, 64, 36).unwrap();
    let i = (18 * 64 + 32) * 4;
    [f.data[i], f.data[i + 1], f.data[i + 2]]
}
#[track_caller]
fn near(name: &str, got: [u8; 3], want: [i32; 3]) {
    for (g, w) in got.iter().zip(want) {
        assert!(
            (*g as i32 - w).abs() <= 3,
            "{name}: {got:?} is not {want:?}"
        );
    }
}
fn effect(clip: &mut Clip, kind: &str, params: Value) {
    clip.effects.push(
        serde_json::from_value(
            json!({"id":new_id("fx"),"kind":kind,"enabled":true,"params":params}),
        )
        .unwrap(),
    );
}

#[test]
fn blend_modes_use_the_picture_below() {
    let (b, s) = ([64u8, 128, 200], [200u8, 100, 50]);
    let f = |v: u8| v as f32 / 255.0;
    let expect = |op: &dyn Fn(f32, f32) -> f32| {
        [0, 1, 2].map(|i| (op(f(b[i]), f(s[i])).clamp(0.0, 1.0) * 255.0).round() as i32)
    };
    let overlay = |b: f32, s: f32| {
        if b <= 0.5 {
            2.0 * b * s
        } else {
            1.0 - 2.0 * (1.0 - b) * (1.0 - s)
        }
    };
    for (name, c) in compositors() {
        for (mode, want) in [
            (BlendMode::Normal, expect(&|_, s| s)),
            (BlendMode::Multiply, expect(&|b, s| b * s)),
            (BlendMode::Screen, expect(&|b, s| b + s - b * s)),
            (BlendMode::Add, expect(&|b, s| b + s)),
            (BlendMode::Difference, expect(&|b, s| (b - s).abs())),
            (BlendMode::Overlay, expect(&overlay)),
        ] {
            let mut scene = Scene::new();
            scene.still(0, 0, b);
            scene.still(1, 0, s).blend_mode = mode;
            near(
                &format!("{name} {mode:?}"),
                center(&c, &scene.project, S),
                want,
            );
        }
    }
}

#[test]
fn adjustment_layers_change_only_what_is_below() {
    for (name, c) in compositors() {
        let mut scene = Scene::new();
        scene.still(0, 0, [200, 40, 40]);
        let grey = scene.push(1, Clip::new("adjustment", "Grade", 0, 0, 2 * S));
        grey.color.saturation = 0.0;
        let got = center(&c, &scene.project, S);
        assert!(got[0].abs_diff(got[2]) < 3, "{name}: {got:?}");
        // The same picture placed above keeps its colour.
        scene
            .project
            .tracks
            .insert(2, Track::new("V3", TrackKind::Video));
        scene.still(2, 0, [200, 40, 40]);
        near(name, center(&c, &scene.project, S), [200, 40, 40]);
    }
}

#[test]
fn a_dissolve_at_a_cut_mixes_both_shots() {
    for (name, c) in compositors() {
        let mut scene = Scene::new();
        scene.still(0, 0, [200, 0, 0]);
        scene.still(0, 2, [0, 0, 200]).transition_in = Some(ClipTransition {
            kind: TransitionKind::CrossDissolve,
            duration_us: S,
        });
        near(
            name,
            center(&c, &scene.project, 2 * S + S / 2),
            [100, 0, 100],
        );
        // Without a neighbour it still fades from black.
        scene.project.tracks[0].clips.remove(0);
        near(name, center(&c, &scene.project, 2 * S + S / 2), [0, 0, 100]);
    }
}

#[test]
fn a_missing_file_leaves_a_gap_but_stops_an_export() {
    for (name, c) in compositors() {
        let mut scene = Scene::new();
        scene.still(0, 0, [10, 200, 30]);
        scene.still(1, 0, [0, 0, 0]);
        std::fs::remove_file(&scene.project.assets[1].path).unwrap();
        near(name, center(&c, &scene.project, S), [10, 200, 30]);
        assert!(c.render_final_frame(&scene.project, S, 64, 36).is_err());
    }
}

#[test]
fn effects_change_pixels_and_follow_keyframes() {
    let Some((_, c)) = compositors().into_iter().find(|(n, _)| *n == "gpu") else {
        eprintln!("no graphics adapter; effects not checked");
        return;
    };
    let mut scene = Scene::new();
    let clip = scene.still(0, 0, [255, 128, 0]);
    effect(clip, "invert", json!({"amount": 0}));
    let key = format!("effect.{}.amount", clip.effects[0].id);
    clip.keyframes.insert(
        key,
        serde_json::from_value(json!([{"time_us":0,"value":0.0,"easing":"linear"},{"time_us":S,"value":100.0,"easing":"linear"}])).unwrap(),
    );
    near("start", center(&c, &scene.project, 0), [255, 128, 0]);
    near("end", center(&c, &scene.project, S), [0, 127, 255]);

    for kind in [
        "blur",
        "glow",
        "mosaic",
        "rgb_split",
        "grain",
        "posterize",
        "mirror",
    ] {
        let mut scene = Scene::new();
        scene.still(0, 0, [180, 150, 90]);
        let path = scene.project.assets[0].path.clone();
        // An off-centre bright bar gives every effect something to change.
        image::RgbImage::from_fn(64, 36, |x, _| {
            image::Rgb(if (6..20).contains(&x) {
                [250, 240, 230]
            } else {
                [70, 90, 140]
            })
        })
        .save(path)
        .unwrap();
        let before = c.render_frame(&scene.project, S, 64, 36).unwrap().data;
        effect(
            &mut scene.project.tracks[0].clips[0],
            kind,
            json!({"amount": 80}),
        );
        let after = c.render_frame(&scene.project, S, 64, 36).unwrap().data;
        let changed = before
            .iter()
            .zip(&after)
            .filter(|(a, b)| a.abs_diff(**b) > 4)
            .count();
        assert!(changed > 100, "{kind} changed {changed} bytes");
        scene.project.tracks[0].clips[0].effects[0].enabled = false;
        assert_eq!(
            c.render_frame(&scene.project, S, 64, 36).unwrap().data,
            before,
            "{kind}"
        );
    }

    let mut scene = Scene::new();
    scene.still(0, 0, [10, 20, 200]);
    let green = scene.still(1, 0, [0, 217, 51]);
    effect(
        green,
        "chroma_key",
        json!({"color":"#00d933","similarity":0.3}),
    );
    near("key", center(&c, &scene.project, S), [10, 20, 200]);
}

#[test]
fn titles_draw_outlines_and_reveal_letters() {
    let mut style = TextStyle {
        font_size: 300.0,
        bg_opacity: 0.0,
        shadow: 0.0,
        stroke_width: 0.0,
        position_y: 0.5,
        ..TextStyle::default()
    };
    let ink = |s: &TextStyle, shown| {
        refilm_engine::rasterize_text_frame("HHHH", s, shown, 320, 180)
            .data
            .chunks_exact(4)
            .filter(|p| p[3] > 128)
            .count()
    };
    let plain = ink(&style, 4);
    assert!(plain > 0, "no font on this computer");
    assert!(ink(&style, 2) < plain * 2 / 3);
    style.stroke_width = 20.0;
    assert!(ink(&style, 4) > plain * 5 / 4);
    // More lines than fit must not panic.
    refilm_engine::rasterize_text_frame(&"line\n".repeat(60), &style, 999, 320, 180);
}

#[test]
fn positive_rotation_turns_clockwise() {
    for (name, c) in compositors() {
        let mut scene = Scene::new();
        scene.still(0, 0, [0, 0, 0]).transform.rotation_deg = 90.0;
        // Red on the left ends up on top.
        image::RgbImage::from_fn(64, 36, |x, _| {
            image::Rgb(if x < 32 { [220, 0, 0] } else { [0, 0, 220] })
        })
        .save(&scene.project.assets[0].path)
        .unwrap();
        let f = c.render_frame(&scene.project, S, 64, 36).unwrap();
        let at = |y: usize| (y * 64 + 32) * 4;
        assert!(f.data[at(6)] > 200, "{name}");
        assert!(f.data[at(30) + 2] > 200, "{name}");
    }
}

#[test]
fn a_mask_hides_or_limits_effects_to_its_shape() {
    let at = |f: &refilm_engine::RgbaFrame, x: usize, y: usize| {
        let i = (y * 64 + x) * 4;
        [f.data[i], f.data[i + 1], f.data[i + 2]]
    };
    for (name, c) in compositors() {
        for (shape, inside, outside) in [
            ("rectangle", (16, 18), (40, 18)),
            ("ellipse", (16, 18), (27, 28)),
            ("line", (40, 4), (40, 32)),
        ] {
            let mut scene = Scene::new();
            let clip = scene.still(0, 0, [200, 100, 50]);
            // Centred a quarter from the left, 40% wide and 60% high.
            clip.mask = serde_json::from_value(
                json!({"shape":shape,"x":if shape == "line" {0.0} else {-0.25},
                "width":0.4,"height":0.6,"feather":0.0}),
            )
            .unwrap();
            let f = c.render_frame(&scene.project, S, 64, 36).unwrap();
            near(name, at(&f, inside.0, inside.1), [200, 100, 50]);
            near(name, at(&f, outside.0, outside.1), [0, 0, 0]);
            let clip = &mut scene.project.tracks[0].clips[0];
            clip.mask.as_mut().unwrap().mode = MaskMode::Effects;
            clip.mask.as_mut().unwrap().invert = true;
            effect(clip, "invert", json!({"amount":100}));
            let f = c.render_frame(&scene.project, S, 64, 36).unwrap();
            near(name, at(&f, inside.0, inside.1), [200, 100, 50]);
            near(name, at(&f, outside.0, outside.1), [55, 155, 205]);
        }
        // On an adjustment layer the shape follows the layer.
        let mut scene = Scene::new();
        scene.still(0, 0, [200, 100, 50]);
        let layer = scene.push(1, Clip::new("adjustment", "Blur", 0, 0, 2 * S));
        layer.mask = Some(Mask {
            feather: 0.0,
            ..Mask::default()
        });
        layer.transform.x = 0.25;
        effect(layer, "invert", json!({"amount":100}));
        let f = c.render_frame(&scene.project, S, 64, 36).unwrap();
        near(name, at(&f, 48, 18), [55, 155, 205]);
        near(name, at(&f, 16, 18), [200, 100, 50]);
    }
}

#[test]
fn software_and_graphics_card_draw_the_same_picture() {
    let all = compositors();
    let [(_, cpu), (_, gpu)] = &all[..] else {
        eprintln!("no graphics adapter, nothing to compare");
        return;
    };
    let mut scene = Scene::new();
    scene.still(0, 0, [90, 120, 60]);
    scene.still(1, 0, [0, 0, 0]);
    image::RgbImage::from_fn(64, 36, |x, y| {
        image::Rgb([(x * 4) as u8, (y * 7) as u8, ((x + y) * 2) as u8])
    })
    .save(&scene.project.assets[1].path)
    .unwrap();
    let looks: Vec<(&str, Value)> = [
        "blur",
        "glow",
        "mosaic",
        "rgb_split",
        "posterize",
        "invert",
        "mirror",
        "grain",
    ]
    .into_iter()
    .map(|kind| (kind, json!({"amount":40})))
    .chain([("chroma_key", json!({"color":"#804020"}))])
    .collect();
    for (kind, params) in looks {
        let clip = &mut scene.project.tracks[1].clips[0];
        clip.effects.clear();
        clip.blend_mode = BlendMode::SoftLight;
        clip.transform.rotation_deg = 12.0;
        clip.transform.scale_x = 0.8;
        clip.color = ColorGrade {
            exposure: 0.2,
            contrast: 1.2,
            shadows: 0.4,
            whites: 0.3,
            vibrance: 0.5,
            vignette: 0.6,
            sharpen: 0.4,
            ..Default::default()
        };
        clip.mask = Some(Mask {
            feather: 0.1,
            width: 0.9,
            height: 0.9,
            ..Mask::default()
        });
        effect(clip, kind, params);
        let [a, b] = [cpu, gpu].map(|c| c.render_frame(&scene.project, S, 128, 72).unwrap());
        let off: u32 = a
            .data
            .iter()
            .zip(&b.data)
            .map(|(a, b)| a.abs_diff(*b) as u32)
            .sum();
        let mean = off as f32 / a.data.len() as f32;
        assert!(mean < 1.5, "{kind} differs by {mean}");
    }
}

fn plugin(code: &str) -> Plugin {
    serde_json::from_value(json!({"id":"test","name":"Test","code":code,
        "params":[{"id":"level","name":"Level","min":0,"max":1,"default":0.5}]}))
    .unwrap()
}

#[test]
fn plugins_draw_with_their_settings_and_explain_mistakes() {
    for (name, c) in compositors() {
        let good = plugin("vec4 effect(vec2 uv) {\n  vec4 c = pick(uv);\n  float n = 0.0;\n  for (int i = 0; i < 4; i++) { n += 0.25; }\n  if (uv.x > 0.5) { return vec4(vec3(u_level * n), c.a); }\n  return c;\n}");
        if name == "cpu" {
            assert!(c.check_plugin(&good).is_err());
            continue;
        }
        c.check_plugin(&good).unwrap();
        let error = c
            .check_plugin(&plugin("vec4 effect(vec2 uv) { return nothing; }"))
            .unwrap_err();
        assert!(!error.is_empty());
        let mut scene = Scene::new();
        scene.project.plugins = vec![good];
        let clip = scene.still(0, 0, [200, 100, 50]);
        effect(clip, "plugin:test", json!({"level":0.8}));
        let f = c.render_frame(&scene.project, S, 64, 36).unwrap();
        near(name, [f.data[0], f.data[1], f.data[2]], [200, 100, 50]);
        let i = (18 * 64 + 50) * 4;
        near(
            name,
            [f.data[i], f.data[i + 1], f.data[i + 2]],
            [204, 204, 204],
        );
    }
}
