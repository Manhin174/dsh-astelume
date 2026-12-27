# Provenance and verification boundaries

`dsh-astelume` is an independent implementation for the `astelume` provider. Its host routes use `/astelume-plugin`. The package uses the official Astelume four-point prism mark. It does not read or modify `dsh-neartoken`. No NearToken code, translations or artwork are included.

The MIT license covers this package's original code. DSH supplies its own runtime and optional peer packages. This distribution contains no bundled DSH or unified-model implementation.

The 0.4 integration was checked against official `@deepseek-ai/dsh-*@0.4.0-rc.1` contracts and `dsh-unified-model@0.9.2`. The RC exposes `saveFile` for individual file attachments. Hosts that expose `saveFiles` are also supported. Local tests and contract checks do not establish live supplier availability, billing outcomes or native Desktop and DSH Go rendering.
