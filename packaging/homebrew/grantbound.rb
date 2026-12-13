class Grantbound < Formula
  desc "Deny-by-default capability-governed coding agent CLI and Studio"
  homepage "https://github.com/Grantbound/agent-harness"
  version "0.3.3"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-darwin-arm64.tar.gz"
      sha256 "e5ed9cb2279d4ec079074494cd4294e049c18f15b6f89691a0172a7a73977919"
    else
      url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-darwin-x64.tar.gz"
      sha256 "5edef483042acb37640941133c74480ee799d4b07892ba898fc1037b22638150"
    end
  end

  on_linux do
    url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-linux-x64.tar.gz"
    sha256 "90f7f108c7d902a304604eb27d62f1e0c94a54121867152477cf347a5a3a5307"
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
