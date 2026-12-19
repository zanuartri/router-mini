# API key design deltas

- QA creates a real key through the dashboard flow and captures the one-time banner in both themes; the banner is conditional on creation.
- The expanded disclosure keeps the status pill in its 56px header and places the revoke explanation/action in a separate panel below it. QA seeds three representative keys and captures expanded and collapsed states.
- Dark banner styling uses the existing dark surface/text tokens for readable key text and a restrained border; the design specs provide no dark banner reference, so this is an intentional theme-consistency delta.
- The light banner uses a thin green border and 12px radius; copy reads “New key (shown once)” and the note is 12px.
- Mobile layout adapts the expanded row and revoke action without horizontal clipping. Figspecs provide collapsed 390px variants only.
