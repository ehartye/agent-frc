# Maintain the robot design field guide

Edit the five phases in `guide.mjs`. Each one states its decision and who makes it, what goes in, the work, what comes out, when it is done, what reopens it, its skills and its further reading. Keep a phase short: a new flag or rule belongs in its skill or doc. `index.html` is the process, `exercises.html` the classroom exercises and `reference.html` the skills and further reading. The build checks linked repository files and requires every installed skill directory to appear in the guide.

`templates/workflow-guide/` provides the header, navigation, footer and theme for every guide page. The Pages build applies the same frame to the field lab, comparison reports and robot showcase examples. The project tools still produce self-contained HTML for downloads and project sites.

The Pages build and `frc-training` launcher both use the workshop in `templates/training/`. The Java coding workshop carries its own JUnit fixture.

Generate a local preview with Node 22 from the repository root. Choose an empty output directory. Open the generated `index.html` in a browser.

```sh
node .github/pages/build.mjs artifacts/workflow-guide --kernel-source KERNEL
```

Pass a clean `frc-design-kernel` checkout at the kernel revision pinned in the [Pages workflow](../workflows/workflow-guide.yml) and `scripts/game-runtime.mjs`. The build runs the four 3D MuJoCo corridor matches in Python 3.14 and embeds the resulting traces, referee receipts and standalone replay assets into `field-lab/`. Use `--guide-only` for a guide preview with no runtime. Each push to main rebuilds the published guide and lab. Relevant pull requests build the site for review. Only the generated output is uploaded to GitHub Pages.

The build copies the bundled theme fonts and their SIL Open Font License files into `fonts/`, so the guide renders Barlow Condensed and Source Sans 3 without relying on fonts installed on the reader's machine.

`install-guide.pdf` covers installing Agent FRC with the example compendium. Edit its text in `install-guide.mjs`, then print it with Chrome and look at every page before committing both files:

```sh
node .github/pages/install-guide.mjs artifacts/install-guide.html
chrome --headless --no-pdf-header-footer --print-to-pdf=.github/pages/install-guide.pdf artifacts/install-guide.html
```

Keep original illustrations and explanatory text here. Link to the project-owned model authoring guide for source and revision requirements. The loader-rate exercise shows a calculation with supplied assumptions. Update a phase when its decision, inputs or outputs change.
