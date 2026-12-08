---
name: frc-start-over
description: "Start over on an FRC robot or subsystem after a design premise changes. Preserve the outgoing design as a numbered iteration, switch to a fresh design and justify each manually retained element."
---

# Start over on a robot design

Choose between two paths based on what the owner asked for:

- **Numbered cutover inside a living project (default):** keep the outgoing design archived in `iterations/` beside the fresh active iteration. Follow steps 1–5 below.
- **Owner-ordered blank-branch reboot:** when the owner explicitly asks for a new blank branch where old work stays on `main` and in git history, follow the [blank-branch reboot path](../../docs/design-iterations.md#start-over-on-a-blank-branch): record the source commit SHA, new branch name, and where the outgoing design's lessons live (wiki pages and `main` paths) in a short reboot note, create **no** `iterations/` folder, and hand off to `frc-project-setup`.

## Numbered cutover

1. Name the decision, outgoing scope and successor intent. If the team is still comparing alternatives, use `frc-preliminary-design` to resolve that choice first.
2. Stop work on the outgoing design, coordinate any active CAD jobs, and gather its high points, images, failed checks and lessons. Pin the actual native source, tests and useful individual elements. Preserve unpublished and restricted evidence privately.
3. Run the [numbered cutover](../../docs/design-iterations.md). Hand every contributor the single active pointer. Begin with a blank working directory and a new Fusion design, including when only one subsystem prompted the restart.
4. Select reuse one item at a time. Manually insert or rebuild the selected element, record its provenance and reason, then rerun the interface checks imposed by its new surroundings. Continue daily work exclusively under the current iteration. Keep the previous public showcase until a replacement clears review.
5. For a component chosen after cutover, use the [sealed-parent occurrence workflow](../../docs/design-iterations.md#select-an-occurrence-after-cutover). Compare the explicit selection to the complete native parent, cold-reopen each derived archive and preserve the outgoing seal. Verify installed attachments separately.
