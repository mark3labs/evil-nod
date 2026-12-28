set -eu
export FFMPEG_FORCE_BUILD=1
cargo build --locked --release --message-format=json-render-diagnostics > artifacts.json
mkdir -p /opt/fframes/deps /opt/rust
jq -r 'select(.reason == "compiler-artifact") | .filenames[] | select(endswith(".rlib") or endswith(".so"))' artifacts.json | xargs cp -t /opt/fframes/deps
cp Cargo.toml example.rs /opt/fframes/
cp -r "$(rustc --print sysroot)"/bin "$(rustc --print sysroot)"/lib /opt/rust/
