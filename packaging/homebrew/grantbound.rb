class Grantbound < Formula
  desc "Deny-by-default capability-governed coding agent CLI and Studio"
  homepage "https://github.com/Grantbound/agent-harness"
  version "0.3.5"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-darwin-arm64.tar.gz"
      sha256 "e9310132e177581f0bc6312b4b74b8801990a7d780fae6ebe850f7d8aaaa22f4"
    else
      url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-darwin-x64.tar.gz"
      sha256 "0a92eecc4c7a668d2cfe1e1a0ef1476ceb15807ee095e2d0a6c61ea34e28bbf5"
    end
  end

  on_linux do
    url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-linux-x64.tar.gz"
    sha256 "8cd917c9b02c4fbd9e4a8e24d84a05170925cacb4b6f1ae8f599c18384846a06"
  end

  def install
    bin.install "grantbound"
    bin.install_symlink "grantbound" => "gb"
    (libexec/"gui").install Dir["gui/*"] if Dir.exist?("gui")
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/grantbound --version")
  end
end
