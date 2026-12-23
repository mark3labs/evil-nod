variable "PREFIX" {}
variable "NOD_IMAGE_TAG" {}
variable "ARCH" {}
variable "EVIL_VERSION" { default = "" }

target "images" {
  matrix = {
    service = ["server", "browser", "workspace", "runtime"]
  }
  name = service
  context = "."
  dockerfile = lookup({
    server = "deployment/self-host/Dockerfile"
    browser = "Dockerfile.browser"
    workspace = "Dockerfile.workspace"
    runtime = "deployment/evil/Dockerfile.runtime"
  }, service, "")
  tags = ["${PREFIX}-${service}:${NOD_IMAGE_TAG}"]
  args = service == "server" ? { VITE_EVIL_BUILD = EVIL_VERSION != "" ? EVIL_VERSION : substr(NOD_IMAGE_TAG, 0, 12) } : {}
  labels = {
    "org.opencontainers.image.source" = "https://github.com/mark3labs/evil-nod"
    "org.opencontainers.image.revision" = NOD_IMAGE_TAG
  }
  cache-from = ["type=gha,scope=evil-${service}-${ARCH}", "type=registry,ref=${PREFIX}-${service}:latest"]
  cache-to = ["type=gha,mode=max,scope=evil-${service}-${ARCH},ignore-error=true", "type=inline"]
  output = ["type=docker"]
}
