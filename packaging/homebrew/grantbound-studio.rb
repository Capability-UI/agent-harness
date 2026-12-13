cask "grantbound-studio" do
  arch arm: "arm64", intel: "x64"

  version "0.3.3"
  sha256 arm:   "f58bf76204b5aa98cf892003763cc05c360dda88cfbc6f770686c3d0f48028b1",
         intel: "f95b63eea704a4a0e88898c93a2944a86d3bc9bc3f192608f3945ff9f45093ea"

  url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-studio-macos-#{arch}.dmg"
  name "Grantbound Studio"
  desc "Deny-by-default capability-governed coding agent desktop studio"
  homepage "https://grantbound.com/download/"

  livecheck do
    url :url
    strategy :github_latest
  end

  app "Grantbound Studio.app"

  zap trash: [
    "~/Library/Application Support/Grantbound Studio",
    "~/Library/Preferences/dev.grantbound.studio.plist",
    "~/Library/Saved Application State/dev.grantbound.studio.savedState",
  ]
end
