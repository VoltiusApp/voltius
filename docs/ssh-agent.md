# Signing in with an SSH agent

Set a host's key to **SSH agent** and the agent on the connecting device signs the login. Pick one of its keys, or leave it at any key: Voltius then tries up to five, in the agent's order. If the agent can't sign with one, the next one follows.

A host with a Keychain identity signs in with that identity. To see the **SSH agent** option, set the identity to **No identity** first.

The agent's path is under **Settings › Hosts › SSH agent**, for sign-in and for agent forwarding. Left empty, Voltius uses `SSH_AUTH_SOCK`, or `\\.\pipe\openssh-ssh-agent` on Windows. The path stays on that device and has to name a local socket or pipe.

SSH agents work on desktop only.

## FIDO2 security keys

The agent talks to the key and asks for its PIN. Voltius shows that the agent is waiting, and waits up to two minutes for the PIN and the touch. The agent doesn't tell Voltius when it moves on from the PIN to the touch, so watch for the key to blink.

With several security keys in the agent, choose the one a host uses. At any key, you may be asked for the PIN of a key that isn't plugged in before the next one is tried.

An `ssh-agent` started without a terminal asks for the PIN through the program in `SSH_ASKPASS`. Set `SSH_ASKPASS` and `SSH_ASKPASS_REQUIRE=force` **before** you start the agent.

### macOS

The system's `ssh-agent` needs a provider library to reach the key, for example Homebrew's `openssh-sk-provider`, and `-P` to be allowed to load it:

```sh
rm -f ~/.ssh/yubikey-agent.sock
export SSH_SK_PROVIDER="<path to the provider's .dylib>"
export SSH_ASKPASS="<path to a script that asks for the PIN>"
export SSH_ASKPASS_REQUIRE=force

eval "$(ssh-agent -s -a ~/.ssh/yubikey-agent.sock -P '/opt/homebrew/Cellar/openssh-sk-provider/*/lib/*')"
ssh-add ~/.ssh/id_ed25519_sk
```

Run this again after a restart: the agent and its keys are gone by then, and a socket file left behind would keep the new agent from starting. That is what the first line removes.

The script for `SSH_ASKPASS` can look like this. Make it executable with `chmod +x`. OpenSSH sets `SSH_ASKPASS_PROMPT=none` when it only wants to say that the key waits for a touch:

```sh
#!/bin/sh
if [ "$SSH_ASKPASS_PROMPT" = none ]; then
  exec osascript -e 'display notification "Touch your security key" with title "SSH agent"'
fi
exec osascript \
  -e 'on run argv' \
  -e 'text returned of (display dialog (item 1 of argv) default answer "" with hidden answer with title "SSH agent")' \
  -e 'end run' "$1"
```

A desktop app doesn't see the variables your shell sets, so enter `~/.ssh/yubikey-agent.sock` as the agent's path in Voltius.
