#!/bin/bash
# The quick tests: accounting checks, app, database rules and the photo-test tools. Made-up data only.
# Docker must be open (for the database rules).
cd "$(dirname "$0")/.." || exit 1
node --test tests/*.test.js
result=$?
echo
if [ $result -eq 0 ]; then
  echo 'RESULT: ALL GOOD. A "✖ ... KNOWN GAP" note above is expected (see README.md).'
else
  echo 'RESULT: SOMETHING FAILED. Look for the lines marked ✖ above.'
fi
exit $result
