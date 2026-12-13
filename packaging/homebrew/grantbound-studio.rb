cask "grantbound-studio" do
  arch arm: "arm64", intel: "x64"

  version "0.3.4"
  sha256 arm:   "60fb8817fd38f16878166db7c89b52363ef8573fcfbe608b3c6714b212fcb1a1",
         intel: "1c38bf3bd08b2685cc536f8a862849b0064a7b11bd35338e872b8a06baed4368"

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
