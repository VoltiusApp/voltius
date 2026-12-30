# NetBird SSH

Create a host with the peer's NetBird address, its SSH port and the remote username. If the peer requires a JWT, Voltius asks for a few values that your administrator can give you: the OIDC issuer, the public device-flow client ID, the scopes and, if needed, an audience and token type. You also enter the SHA256 fingerprint of the SSH host key. Get it from your administrator through a channel you trust.

Then open the sign-in page, confirm the code it shows and go back to the same terminal tab. Voltius remembers the public settings on this device and requests a new token for each sign-in.

For administrators: the identity provider must advertise its device authorization and token endpoints on the issuer's HTTPS origin, and the JWT it issues must be one the NetBird deployment accepts.
