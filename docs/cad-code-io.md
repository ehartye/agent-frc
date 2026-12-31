# Transfer CAD measurements into a simulation and robot code

Name the exact source file, revision, component or body identity, reference frame and units. Record which measurements came directly from CAD and which mass, density or friction values the team supplied. Include the uncertainty and omitted components.

## Decoupled Detailed-to-Robot-Code contract (`agent-frc/detailed-handoff@1`)

Detailed Design exports a frozen `agent-frc/detailed-handoff@1` snapshot (`cad/detailed-design/designs/<ID>/detailed-handoff.json`) capturing the design origin, drivetrain type, frame datums, mass/envelope summary, and subsystem interfaces:

```sh
# Export from Detailed Design (or pass --emit-handoff to detailed:checkpoint -- dd3)
npm run phase:contract -- detailed-handoff --design 1.0 --drivetrain swerve

# Ingest into Robot Code (writes robot-code/detailed-handoff.json)
npm run robot-code:seed -- --from-detailed 1.0

# Or start Robot Code standalone before CAD is frozen
npm run robot-code:seed -- --standalone --drivetrain swerve --design-name "Standalone Robot"

# Check advisory cross-phase sync (standalone | synced | upstream-advanced | return-open)
npm run handoff:status
```

Reject a stale source, ambiguous body, missing datum or incompatible units before running code. When simulation or robot testing exposes a geometry, mount, sensor-frame or travel mismatch in CAD, open a structured kickback (`agent-frc/phase-return@1`):

```sh
npm run phase:return -- --from-phase robot-code --to-phase detailed-design --from-artifact robot-code/detailed-handoff.json --reason "Camera mount transform conflicts with intake sweep." --requested-action "Confirm camera datum in detailed design 1.1."
```

## Verification

Exercise one independently predictable position or motion. Save expected and observed values and the difference. Use [native export checks](native-viewer-contracts.md) to match the exported object inventory, and [trace diagnostics](trace-diagnostics.md) to evaluate simulated feedback.
