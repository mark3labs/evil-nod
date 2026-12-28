use fframes::{
    AudioMap, Duration, EncoderOptions, FFramesContext, Frame, RenderOptions, Svgr, Video,
};

struct Motion;

impl Video for Motion {
    const FPS: usize = 24;
    const WIDTH: usize = 640;
    const HEIGHT: usize = 360;

    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(2.0)
    }

    fn audio(&self) -> AudioMap<'_> {
        AudioMap::none()
    }

    fn render_frame<'a>(&'a self, frame: Frame, _: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let x = 60.0 + 260.0 * frame.seconds();
        fframes::svgr!(
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width={Self::WIDTH} height={Self::HEIGHT}>
                <rect width="640" height="360" fill="#132236"/>
                <circle cx={x} cy="180" r="40" fill="#ffbc66"/>
            </svg>
        )
    }
}

fn main() -> std::process::ExitCode {
    let options = RenderOptions {
        load_system_fonts: true,
        video_encoder_options: EncoderOptions {
            preferred_encoder: Some("libx264"),
            ..Default::default()
        },
        ..Default::default()
    };
    fframes::cli::new(&Motion, options).run()
}
