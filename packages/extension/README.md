# @ascend/extension

Empty by design. The MV3 extension is **Stage 2** work — site blocking, Capture forwarding, the
side panel and Reminder notifications — see `DESIGN.md` §15.

`src/` holds no code yet, so this package is excluded from the root `build` and `typecheck`
scripts. Its own `package.json` scripts already point at `build.ts` and `src/background.ts`;
they start working when those files exist, at which point add the package back to the root
scripts.
