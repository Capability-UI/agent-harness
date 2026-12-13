cask "grantbound-studio" do
  arch arm: "arm64", intel: "x64"

  version "0.2.1"
  sha256 arm:   "f9fb04688e7451dc26c79fe0105d36fc7ebbeea0bc5d2c52eee3fb9f6acaf593",
         intel: "c63fa77a592b3c9b3d04647744ddc78f17d79e37612100296a0437765d54fdbe"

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
