class Grantbound < Formula
  desc "Deny-by-default capability-governed coding agent CLI and Studio"
  homepage "https://github.com/Capability-UI/agent-harness"
  version "0.2.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/Capability-UI/agent-harness/releases/download/v#{version}/grantbound-darwin-arm64.tar.gz"
      sha256 "REPLACE_WITH_DARWIN_ARM64_SHA256"
    else
      url "https://github.com/Capability-UI/agent-harness/releases/download/v#{version}/grantbound-darwin-x64.tar.gz"
      sha256 "REPLACE_WITH_DARWIN_X64_SHA256"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/Capability-UI/agent-harness/releases/download/v#{version}/grantbound-linux-arm64.tar.gz"
      sha256 "REPLACE_WITH_LINUX_ARM64_SHA256"
    else
      url "https://github.com/Capability-UI/agent-harness/releases/download/v#{version}/grantbound-linux-x64.tar.gz"
      sha256 "REPLACE_WITH_LINUX_X64_SHA256"
    end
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
