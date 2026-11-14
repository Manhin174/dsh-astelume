# Astelume for DSH

Independent DSH Host/Client provider integration for Astelume device authorization, account status, authenticated model/group/protocol selection, and text-only streaming model access.

## Scope

- Uses a dedicated `dsh-astelume` credential record and Astelume device grant.
- Reads the authenticated account catalog and routing document; public pricing is never used for access decisions.
- Sends the authenticated `X-Astelume-Group` header for every stream.
- Keeps image/media generation unavailable until an explicit capability contract exists.
- Revokes the server-side device before deleting the local credential; unknown revoke outcomes preserve the credential.

This package is not an installation, deployment, production, paid-request, or account-management script. It does not modify the independent `dsh-neartoken@0.24.0` package.

## Verification

Run the package's local Node tests and syntax checks, then `npm pack --ignore-scripts --dry-run` or equivalent file-list/SHA inspection. No install or profile mutation is required for local verification. Live Client slot registration and rendered UI remain unverified when the Client Inspect connection is unavailable.
