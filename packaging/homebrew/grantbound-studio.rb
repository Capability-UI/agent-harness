cask "grantbound-studio" do
  arch arm: "arm64", intel: "x64"

  version "0.3.5"
  sha256 arm:   "9d34b0a28bb1574da55894a3b40f6b7ea601d04ae071b1ebc968d2a306dc886a",
         intel: "71c9ef5d7c2614a96f7cd871ff0a752823ef1d446f922e3768c075034633b665"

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
