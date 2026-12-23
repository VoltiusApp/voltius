# Signing in with an SSH agent

Set a host's key to **SSH agent** and the agent on the connecting device signs the login. Pick one of its keys, or leave it at any key: Voltius then tries up to five, in the agent's order.

The agent's path is under **Settings › Hosts › SSH agent**, for sign-in and for agent forwarding. Left empty, Voltius uses `SSH_AUTH_SOCK`, or `\\.\pipe\openssh-ssh-agent` on Windows. The path stays on that device and has to name a local socket or pipe.

SSH agents work on desktop only.

## FIDO2 security keys

The agent talks to the key and asks for its PIN. Voltius shows that the agent is waiting, and waits up to two minutes for the PIN and the touch.

An `ssh-agent` started without a terminal asks for the PIN through the program in `SSH_ASKPASS`. Set `SSH_ASKPASS` and `SSH_ASKPASS_REQUIRE=force` **before** you start the agent.

### macOS

The system's `ssh-agent` needs a provider library to reach the key, for example Homebrew's `openssh-sk-provider`, and `-P` to be allowed to load it:

```sh
export SSH_SK_PROVIDER="<path to the provider's .dylib>"
export SSH_ASKPASS="<path to a script that asks for the PIN>"
export SSH_ASKPASS_REQUIRE=force

eval "$(ssh-agent -s -a ~/.ssh/yubikey-agent.sock -P '/opt/homebrew/Cellar/openssh-sk-provider/*/lib/*')"
ssh-add ~/.ssh/id_ed25519_sk
```

A desktop app doesn't see the variables your shell sets, so enter `~/.ssh/yubikey-agent.sock` as the agent's path in Voltius.
