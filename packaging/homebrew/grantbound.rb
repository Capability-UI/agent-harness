class Grantbound < Formula
  desc "Deny-by-default capability-governed coding agent CLI and Studio"
  homepage "https://github.com/Grantbound/agent-harness"
  version "0.2.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-darwin-arm64.tar.gz"
      sha256 "623dff9704e34fc6ee934418bd0d2ff31228ebdac3f534830f7e44c2d233c241"
    else
      url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-darwin-x64.tar.gz"
      sha256 "19ba0b5ea2b0e47ae88502c48f2f90ada2986c6fabb37031c732329720b88563"
    end
  end

  on_linux do
    url "https://github.com/Grantbound/agent-harness/releases/download/v#{version}/grantbound-linux-x64.tar.gz"
    sha256 "ab20e40593b7d04dc13f974f256edc3b5ca8077b7af3675a58e484793e415b74"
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
