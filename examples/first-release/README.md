# Disposable first-release repository

Copy this entire directory, including `.github`, into a new repository to practice
ReleaseStride with invented data. It has no dependencies or deployment workflow.
It runs on Node.js 26+ with `npm test`.

Follow the [first release walkthrough](https://github.com/naveenila-dev/release-stride/blob/main/docs/first-release.md)
to initialize `main`, connect your GitHub App, create a pipeline and promote a change.
Installing ReleaseStride creates chargeable AWS resources; this example's CI runs
only tests and needs no AWS credentials or repository secrets.

For a first change, replace `Hello` with `Welcome` in `src/greeting.mjs`, update the
two expected strings in `tests/greeting.test.mjs`, and run `npm test`. Make that
change on the generated work branch after pipeline and work item creation.

In GitHub, allow squash merging only and require reviews and the **Example tests**
check on every stage branch after the workflow has run. Keep branch protections
and normal review rules in place throughout the exercise. A passing test and a
merged stage branch do not mean an application has been deployed.

To retire the example, first finish/cancel active promotions and deactivate its
pipeline. Then remove the GitHub App's access and archive or delete this disposable
repository in GitHub when its contents are no longer needed. Pipeline deletion is
not implemented; deactivated pipeline history remains in ReleaseStride. Removing
this example does not remove the AWS application or its retained resources.
