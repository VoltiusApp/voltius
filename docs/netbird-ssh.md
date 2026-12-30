# NetBird SSH

Connect to the peer’s NetBird address using its SSH port and remote username. If the peer requires a JWT, Voltius asks for your administrator’s OIDC issuer, public device-flow client ID, scopes, optional audience and token type. Enter the SSH host key’s SHA256 fingerprint obtained from your administrator through a trusted channel. Open the sign-in page, confirm the displayed code, then return to the same terminal tab.

The identity provider must advertise device authorization and token endpoints on the issuer’s HTTPS origin and issue a JWT that the NetBird deployment accepts. Voltius remembers the public settings on this device and requests a fresh token for each sign-in.
