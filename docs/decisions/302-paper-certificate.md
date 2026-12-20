# ADR-302: Whether a face is paper is a certificate, read in closed form

**Status:** Accepted, November 2026.

## Context

A face is paper when it bends from flat stock without stretching: it is
developable, its Gaussian curvature is zero everywhere. The kernel needs
to answer "is this face paper?" in many places: a verb that should warn
when it turns a paper face into one that is not, a flat pattern that
must not pretend a stretched face lies flat, a builder asking how a face
can be made.

The obvious answer is to measure: sample the surface, estimate the
Gaussian curvature `K`, and call the face paper when `|K|·L²` (the
curvature made scale-free by the face's size `L`) is small enough
everywhere. That is a test with a threshold and a sampling. It can pass
a face that is slightly doubly curved, and it can fail a true developable
near a sharp fold of its rulings. It is evidence, not proof.

## Decision

The answer is a certificate at one of four levels, strongest first:

| Level | Meaning |
|---|---|
| `constructed` | Developable by how it was made: a plane, a developable Bézier patch that passes its admission test (ADR-009), a tangent developable (ADR-031), or a cut of one of these. |
| `recognized` | Shown developable by an exact test on its rails: a circular cylinder or cone (ADR-134); a general cylinder (every ruling parallel to one direction); a general cone (every ruling through one apex, found as the point nearest every ruling line by least squares); a general developable clear of its edge of regression (`det[A′, B′, B − A] ≡ 0` along the rails, with no singular point between them); or a flat face stored as a rail pair (both rails in one plane). |
| `measured` | `|K|·L²` inside the scale-free band at sampled points, or rulings that keep one tangent plane within the band. Reported, never treated as paper. |
| `none` | Doubly curved or twisted, or not readable. |

**Paper means `constructed` or `recognized`.** Only those two levels are
paper. A face that is only `measured` is not called paper anywhere a
decision depends on it. A face on another face's surface (a host patch)
has its host's certificate.

**Closed form first.** The certificate is read off what the face is (its
kind, and for a rail pair its rails), and a measurement is taken only
when no closed form applies. A measured face is never upgraded to
`constructed`.

**Verbs say when they lose paper.** A verb that changes a face from paper
to not paper says so in a notice on its result: a skin between two skew
lines, a twisting move of a flat quad, a loft between profiles turned
against each other, a revolve of a curved profile (a sphere, a torus).
The verb still runs: a doubly curved face can be what the person wants.
The notice tells them it will not unfold.

## Consequences

- "Paper" in the kernel is a statement with a reason behind it, not a
  threshold that a slightly stretched face can pass.
- A face that is developable only by measurement (for example, a general
  ruled face that happens to be very nearly developable) is not paper
  until it is rebuilt as a kind that is, or recognized as one.
- New recognition rules raise faces to `recognized` without changing how
  they are stored (ADR-134: recognize, don't add face kinds).

## In the code

- `packages/kernel/src/core/analysis/PaperCertificate.ts`, `packages/kernel/src/core/analysis/DevelopabilityCertificate.ts`
- `packages/kernel/src/core/math/RailPairRecognize.ts`
- `packages/kernel/src/core/analysis/Buildability.ts`
- `packages/kernel/src/core/verbs/paperNotice.ts`
- [`docs/kernel/PAPER.md`](../kernel/PAPER.md)
