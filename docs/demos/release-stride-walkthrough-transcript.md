# Expanded walkthrough transcript

Local demo, version 1.0.0. AI-generated narration using Sound. No music.

## 00:00 — Choose what moves

ReleaseStride helps GitHub teams choose which changes move through their release branches. Here, each card keeps its owner and work branch visible. This is the local demo: GitHub and AWS actions are simulated, with no live repositories or cloud deployments.

## 00:20 — Select two, hold one

Let's load Select two, hold one. All three changes start in Integration. We'll select work items two oh one and two oh two, leaving two oh three unchecked. Promote selected prepares their next stage together, while the other change stays behind.

## 00:48 — Git progress and deployment

Reaching a branch is different from deploying an application. Open Pipeline details, then Check deployments. This example deliberately shows successful C I alongside a failed deployment. The panel inspects outcomes for an exact commit; it doesn't verify which version is currently serving users.

## 01:08 — Keep squash groups together

Back on the board, those two promoted changes now share a squash commit. Their cards show a promotion group, because they must continue together. Selecting either card selects the complete group. This keeps later releases consistent with the Git history already created.

## 01:28 — Hand conflicts to the owner

Now load Conflict assigned to owner. The promotion is blocked on an invoice file, and an in-app resolution request already belongs to its developer. Switch to the developer view to see that request, its destination stage, and the resolution instructions.

## 01:48 — Resolve, then request review

In a real repository, the developer would resolve the conflicting files, apply the remaining commits in order, and push the branch. Here, Submit resolution simulates that work and prepares a review pull request. The developer still cannot merge into the next release stage.

## 02:08 — Manager review and history

Switch back to administrator and open Promotions. After the required review and checks, Merge and promote moves the resolved work into user acceptance testing. Activity history records the handoff and advancement. The local demo shows the workflow, without executing a real Git conflict resolution.

## 02:28 — Try the local demo

To try it, install dependencies and run the local demo. Scenario controls reset these examples whenever you want to repeat them. For real releases, follow the AWS installation and first release guides. Configure sign-in, repository access, squash merging, reviews, and required checks.

At 00:40–00:48 the walkthrough pauses for the readiness panel. GitHub reviews, checks and protections remain authoritative. At 02:48–03:00 the end card shows local demo commands and guide links. These are silent reading pauses.
