#!/bin/bash
grep -q EICAR "${@: -1}" && exit 1
exit 0
