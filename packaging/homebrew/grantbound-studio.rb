cask "grantbound-studio" do
  arch arm: "arm64", intel: "x64"

  version "0.3.1"
  sha256 arm:   "82c4bd3ad67cfd3cc4fcb17d7a14a4e78ed90f1047981c0e34b583b3ba906226",
         intel: "2e6f0d9ed2ee58fcbfa855707c65bfa9803034f0f7a136b53a814fcb0bd20817"

  url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-studio-macos-#{arch}.dmg"
  name "Grantbound Studio"
  desc "Deny-by-default capability-governed coding agent desktop studio"
  homepage "https://grantbound.com/download/"

  livecheck do
    url :url
    strategy :github_latest
  end

  app "Grantbound Studio.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/Grantbound Studio.app"],
                   sudo: false
  end

  zap trash: [
    "~/Library/Application Support/Grantbound Studio",
    "~/Library/Preferences/dev.grantbound.studio.plist",
    "~/Library/Saved Application State/dev.grantbound.studio.savedState",
  ]
end
