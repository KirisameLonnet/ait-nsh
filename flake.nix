{
  description = "Ait NSH client dev environment (nsh CLI + Rust toolchain for nshm modules)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachSystem [ "aarch64-darwin" "x86_64-darwin" "x86_64-linux" "aarch64-linux" ] (system:
      let
        pkgs = import nixpkgs { inherit system; };

        nshVersion = "0.12.0";

        # Official release tarballs from https://github.com/longbridge/nsh/releases
        nshAssets = {
          aarch64-darwin = {
            name = "nsh-macos-arm64";
            sha256 = "630bf19f5a5c056029a3d6d87053ba3432773b0d5abc936663c8932dd75ed5b2";
          };
          x86_64-darwin = {
            name = "nsh-macos-x86_64";
            sha256 = "c916ac8ee3759f7e00db51b7b743e4acc367d6373632f37e61d9b019d578a10f";
          };
          x86_64-linux = {
            name = "nsh-linux-x86_64";
            sha256 = "51bfac1ad4a0cda659142aa786fb90de2f141ef26c8c93571348c13a9a693cb0";
          };
          aarch64-linux = {
            name = "nsh-linux-arm64";
            sha256 = "f944b07238214d1e625d49dde7a15652d838f759e44524fbe62a3a9ba0d3cbf3";
          };
        };

        asset = nshAssets.${system};

        # nsh finds its runtimes next to bin/nsh, so the distribution stays whole
        # under libexec/nsh and only bin/nsh is symlinked onto PATH.
        nsh = pkgs.stdenvNoCC.mkDerivation {
          pname = "nsh";
          version = nshVersion;
          src = pkgs.fetchurl {
            url = "https://github.com/longbridge/nsh/releases/download/v${nshVersion}/${asset.name}.tar.gz";
            inherit (asset) sha256;
          };
          sourceRoot = "nsh";
          dontConfigure = true;
          dontBuild = true;
          # Prebuilt binaries/runtimes: do not strip, patch or re-sign.
          dontFixup = true;
          installPhase = ''
            mkdir -p $out/libexec $out/bin
            cp -r . $out/libexec/nsh
            ln -s $out/libexec/nsh/bin/nsh $out/bin/nsh
          '';
          meta = {
            description = "Native Shell (nsh) CLI";
            homepage = "https://github.com/longbridge/nsh";
            platforms = builtins.attrNames nshAssets;
          };
        };
        # On Linux, bake buildInputs' Nix library dirs into linked Rust binaries'
        # RUNPATH via NIX_LDFLAGS so Cargo/nsh executables (e.g. describe, linux-host)
        # find libasound, gtk4, etc. without polluting LD_LIBRARY_PATH for host tools.
        linuxShellHook = pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isLinux ''
          for flag in $NIX_LDFLAGS -L${pkgs.stdenv.cc.cc.lib}/lib; do
            case "$flag" in
              -L/nix/store/*)
                dir="''${flag#-L}"
                case " $NIX_LDFLAGS " in
                  *" -rpath $dir "*) ;;
                  *) NIX_LDFLAGS="$NIX_LDFLAGS -rpath $dir" ;;
                esac
                ;;
            esac
          done
          export NIX_LDFLAGS
        '';

        # On macOS, nsh (macOS/iOS targets, actool, codesign, swiftc) and libghostty
        # rely on the host Xcode installation and system frameworks (CoreAudio,
        # Security, Metal, AppKit). mkShellNoCC keeps Nix's cc-wrapper and apple-sdk
        # from shadowing host Xcode or pinning SDKROOT across macOS/iOS builds.
        darwinShellHook = pkgs.lib.optionalString pkgs.stdenv.hostPlatform.isDarwin ''
          case "''${DEVELOPER_DIR:-}" in /nix/store/*) unset DEVELOPER_DIR ;; esac
          case "''${SDKROOT:-}" in /nix/store/*) unset SDKROOT ;; esac
          unset NIX_CFLAGS_COMPILE NIX_LDFLAGS
          if [ ! -x /usr/bin/xcode-select ] || ! /usr/bin/xcode-select -p >/dev/null 2>&1; then
            echo "warning: Xcode / Command Line Tools not found — install Xcode for macOS/iOS builds" >&2
          fi
        '';

        mkShell =
          if pkgs.stdenv.hostPlatform.isDarwin then pkgs.mkShellNoCC else pkgs.mkShell;
      in
      {
        packages = {
          inherit nsh;
          default = nsh;
        };

        devShells.default = mkShell {
          packages = [
            nsh
            # Client-side Rust `nshm` modules (ext/) and standalone aitd build (scripts/build-aitd.sh)
            pkgs.rustc
            pkgs.cargo
            pkgs.rustfmt
            pkgs.clippy
            # libghostty, the terminal engine, builds with Zig 0.15 only
            pkgs.zig_0_15
            pkgs.git
            pkgs.pkg-config
          ];

          buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
            pkgs.gtk4
            pkgs.alsa-lib
          ];

          shellHook = ''
            ${linuxShellHook}
            ${darwinShellHook}
            echo "nsh $(nsh --version 2>/dev/null) ready — try: nsh check"
          '';
        };
      });
}
