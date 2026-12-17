# Google Health TCX test fixtures

The five XML examples in this directory are distributed under the
[Apache License, Version 2.0](LICENSE.txt). They are public examples for offline
import tests and are excluded from the published Sports Lib package.

## Google Health CLI

Copyright 2026 Google LLC

`gpsTCX.tcx`, `indoorTCX.tcx`, `extensionsTCX.tcx` and `multiLapTCX.tcx`
are the unchanged XML strings from the corresponding constants in
[`pkg/output/tcx_test.go`](https://github.com/Google-Health-API/google-health-cli/blob/9cf02743d9ca051500b7c1c181eb88a9ae8988a5/pkg/output/tcx_test.go).
Each string was extracted into a standalone file without the Go delimiters.
The [upstream license](https://github.com/Google-Health-API/google-health-cli/blob/9cf02743d9ca051500b7c1c181eb88a9ae8988a5/LICENSE.md)
is reproduced in this directory.

## Google for Developers

`workoutGuide.tcx` reproduces the XML response from “Export GPS route” in
[Develop Workout Experiences with Google Health API](https://developers.google.com/health/data-types/workouts).
The example was extracted without the surrounding page indentation. Its values are unchanged.
The guide licenses code samples under Apache 2.0. See the
[Google Developers site policies](https://developers.google.com/terms/site-policies).
