---
created: 2031-04-01
updated: 2031-04-01
name: Atlas cash outlook
chart: line
reference: 0
series:
  - role: actual
    metric: Atlas closing cash
  - role: baseline
    model: Atlas runway
    output: closing
    scenario: Plan
  - role: comparison
    model: Atlas runway
    output: closing
    scenario: Later hire
---

Show the actual balance once, then branch at the last close.
Label each forecast directly and mark its first nonpositive close if the forecast reaches one.
