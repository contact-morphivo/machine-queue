# Preparing a source release

Machine Queue ships as a source preview under the [MIT License](../LICENSE).
The public source branch and the static demonstration have separate histories.
A clean working directory alone says nothing about commit metadata or attachments.

1. Select the reviewed commit. Record its successful local checks, tested
   platforms, known gaps and the decision about the release license. Confirm
   that dependency notices and any media can travel with the release.
2. Export only the reviewed source tree into a new directory. Exclude Git
   metadata, tags, reflogs, private remotes, issue references, CI output, build
   caches, user settings, real provider files, key material, databases and logs.
   Do not copy the development checkout or change its visibility.
3. Inspect paths, text, archives, executable bits, generated files, image
   metadata and every visible example. Search for personal names, account
   identifiers, hostnames, addresses, tokens, private project terms, internal
   issue numbers, stale links and local directory names. Preserve necessary
   third-party attribution. Review both the code and the dependency lockfile.
4. Open the exported README without the original checkout. Check relative
   images, both diagrams and links. Install the wheel into an empty environment
   and run the smoke test against an isolated home. Exercise each target
   operating system before claiming platform support.
5. Get the owner's explicit approval of the destination, author identity,
   license and exact contents. Use a single root commit for the first public
   snapshot. Verify the author and committer use the approved GitHub noreply
   address. Inspect the exported tree, refs and anonymous download.

## Static demo and film

The [public site](https://contact-morphivo.github.io/machine-queue/) is served
from the root of `gh-pages`. Keep that branch independent of the source tree.
Generate the [offline demo](TESTING.md#agent-demo) in a clean checkout. Use
only the reviewed replay at `demo/index.html`, the bilingual player, its two
film files and covers, the license and static site files. Check each asset,
including container metadata and embedded data. Exclude local recordings,
drafts, working directories and test reports.

Verify the project-relative URLs, desktop and narrow layouts, both languages,
chapter seeking and demo controls. Check the browser network log for accidental
connections to a queue. Confirm anonymous access after deployment.

Export and review are local operations. No tool in this project publishes a
package, creates a public repository or posts on behalf of the operator.
