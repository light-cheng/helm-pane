// Which build of Helm a session runs: <plugin.json version>+r<n>. The +r<n>
// suffix marks a development build and is bumped by hand whenever code
// changes, so `/helm projects` tells new code from old; a release drops it.
export const HELM_BUILD = '0.1.7'
