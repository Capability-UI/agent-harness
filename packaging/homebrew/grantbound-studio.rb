cask "grantbound-studio" do
  arch arm: "arm64", intel: "x64"

  version "0.3.2"
  sha256 arm:   "ad1f4c40a19492c31595dfecedaf5c9254c8068a9f142908c28c4066e5df209b",
         intel: "5e594cd4671ce9dcc481e6edbe02e2f8fa8f65dd2f9d381cdc34901fa5cf0d79"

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
