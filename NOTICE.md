# Provenance and verification boundaries

This package is an independent, clean-room implementation (`dsh-astelume`, provider `astelume`, Host route prefix `/astelume-plugin`, plugin configuration slot `dsh-astelume`, original SVG artwork, and modular `src/client/*` UI). It neither reads nor modifies `dsh-neartoken`; no NearToken runtime code, artwork, or translations were copied into this package.

Official DSH contracts (`@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-credentials`, `plugins.bundle.config`, `conversation.input.model`, `conversation.input.model.label`, `tools.register`, and `attachments`) were verified against installed official `@deepseek-ai/*` packages.

The MIT license covers this package's original code and artwork. Official DSH runtime peer packages are supplied by DSH and are not bundled. Local unit tests and syntax/bundle checks do not replace live DSH Desktop UI rendering or authenticated server-side acceptance checks.
