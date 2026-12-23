# Mujika

A now-playing music pill for GNOME Shell. Like all the other extensions by me, this one too is made as per my personalization.

| Touchpad | Action |
| --- | --- |
| Click | Play or pause |
| Swipe left with two fingers | Next track |
| Swipe right with two fingers | Previous track |
| Two-finger click (secondary click) | Raise the player window |

I don't have a mouse :(

## Nix / Flake

```nix
inputs.mujika.url = "github:MasterZack69/mujika";

# environment.systemPackages or home.packages
inputs.mujika.packages.${pkgs.stdenv.hostPlatform.system}.default
```

Binary cache (leave `inputs.nixpkgs.follows` unset for cache hits):

```nix
nix.settings = {
  extra-substituters = [ "https://masterzack69.cachix.org" ];
  extra-trusted-public-keys = [
    "masterzack69.cachix.org-1:bY93ObKV50q1i4YAv3ZevSFIa5+t5qjnX8k4KpJMCac="
  ];
};
```
