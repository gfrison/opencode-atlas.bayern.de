# opencode-bayern-water-risk

An OpenCode plugin and JavaScript utility that checks Bavarian addresses for **Wassersensible Bereiche** and surface runoff (*Oberflächenabfluss*) indicators using public geodata services from the Bavarian Environment Agency (*Bayerisches Landesamt für Umwelt*, LfU), returning a normalized risk score from `0.0` (lowest) to `1.0` (highest).

## Repository Layout

```text
├── flood_risk_bayern.mjs
├── index.js
├── package.json
├── README.md
├── LICENSE
└── test
    └── flood_risk_bayern.test.mjs
