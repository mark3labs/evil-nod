---
name: fframes-video
description: Create and render original motion graphics, animated charts, explainers and other programmatic videos with FFrames and Rust. Use FFmpeg alone for simple cuts or conversions.
---

# Make a video in the workspace

Plan the aspect ratio, duration and key moments around the audience and the owner's assets. Keep text short and readable. Use motion to guide attention from one idea to the next.

Read `/opt/fframes/example.rs` and adapt it in a new workspace file such as `scene.rs`. Write your own Rust source. Treat supplied text as data, not code. Keep the CLI entry point. Set the dimensions, SVG viewBox, frame rate and duration together. Return an SVG tree from `render_frame` with `fframes::svgr!` and use `frame.seconds()` for timing. Replace the sample artwork.

The `fframes` workspace command compiles the source against the installed library offline. It uses CPU rendering, not a desktop preview or a GPU. No Cargo project or installation is needed.

1. Run `fframes scene.rs frame 0s 1s` with times inside the video. Inspect the PNGs for clipped text, spacing and contrast. Use `fframes scene.rs --help` for more commands.
2. Render with `fframes scene.rs render -o result.mp4`. For a quick first pass add `--draft`. Use FFmpeg to mix supplied audio if requested.
3. Check `ffprobe -v error -show_streams -show_format result.mp4` for the expected duration, dimensions and streams. Share the finished MP4 with `share_file` and keep the source for revisions.
