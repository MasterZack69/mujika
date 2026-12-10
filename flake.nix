{
  description = "A now-playing music pill for the GNOME shell";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    systems.url = "github:nix-systems/default-linux";
  };

  outputs =
    {
      self,
      nixpkgs,
      systems,
      ...
    }:
    let
      eachSystem = nixpkgs.lib.genAttrs (import systems);
      uuid = "mujika@masterzack69";
    in
    {
      packages = eachSystem (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          inherit (pkgs) lib;
          version = "0.1.0";
          meta = {
            homepage = "https://github.com/MasterZack69/mujika";
            license = lib.licenses.agpl3Only;
            platforms = lib.platforms.linux;
          };
          mujikad = pkgs.rustPlatform.buildRustPackage {
            pname = "mujikad";
            inherit version;
            src = lib.fileset.toSource {
              root = ./.;
              fileset = lib.fileset.unions [
                ./Cargo.toml
                ./Cargo.lock
                ./src
              ];
            };
            cargoLock.lockFile = ./Cargo.lock;
            meta = meta // {
              mainProgram = "mujikad";
            };
          };
          mujika = pkgs.stdenvNoCC.mkDerivation {
            pname = "mujika-gnome-extension";
            inherit version;
            src = ./extension;
            dontBuild = true;
            installPhase = ''
              runHook preInstall
              dir="$out/share/gnome-shell/extensions/${uuid}"
              mkdir -p "$dir"
              cp *.js *.css *.json "$dir/"
              substituteInPlace "$dir/extension.js" \
                --replace-fail '@MUJIKAD@' '${mujikad}/bin/mujikad'
              runHook postInstall
            '';
            passthru = {
              extensionUuid = uuid;
              inherit mujikad;
            };
            meta = meta // {
              description = "Now playing in the GNOME top bar";
            };
          };
        in
        {
          inherit mujikad mujika;
          default = mujika;
        }
      );

      apps = eachSystem (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.mujikad}/bin/mujikad";
          meta.description = "Stream the current MPRIS track";
        };
      });

      checks = eachSystem (system: {
        inherit (self.packages.${system}) mujika mujikad;
      });
      formatter = eachSystem (system: nixpkgs.legacyPackages.${system}.nixfmt);
      devShells = eachSystem (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              cargo
              rustc
              rustfmt
              clippy
              gjs
            ];
          };
        }
      );
    };
}
