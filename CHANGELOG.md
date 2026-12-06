## [0.21.4](https://github.com/mogretici/nestlens/compare/v0.21.3...v0.21.4) (2026-12-06)


### Bug Fixes

* **masking:** hide userAgent and ip wherever their header is hidden ([20d5f3e](https://github.com/mogretici/nestlens/commit/20d5f3e02157c71ea439899e8a475b59101f29ac))


### Performance Improvements

* **graphql:** skip the header-copy pass when the watcher hides no header ([06800f9](https://github.com/mogretici/nestlens/commit/06800f974183b737c221b1269dac98a832236712))

## [0.21.3](https://github.com/mogretici/nestlens/compare/v0.21.2...v0.21.3) (2026-12-01)


### Bug Fixes

* **dashboard:** update react-router to 7.18.7 ([9a2d3f1](https://github.com/mogretici/nestlens/commit/9a2d3f1f27812de896a50e354c6288fa7d74969a))

## [0.21.2](https://github.com/mogretici/nestlens/compare/v0.21.1...v0.21.2) (2026-12-01)


### Bug Fixes

* **command:** name no result as kept out of a published event ([19951da](https://github.com/mogretici/nestlens/commit/19951daa5aa5bb0aab168b529f71ef633e1b6b2b))
* **dashboard:** copy a recorded 0, null, false or empty string ([b2618c3](https://github.com/mogretici/nestlens/commit/b2618c3b502bd52c609b9dfca3f153c6505d2c52))
* **dashboard:** name the option that kept an exception's message data out ([8633469](https://github.com/mogretici/nestlens/commit/8633469130004d41b734b6b9be40769f8a856dcf))
* **dashboard:** name the option that kept an exception's request body out ([843687a](https://github.com/mogretici/nestlens/commit/843687a3a37ae0fbd9d269370b1cc81cb34330ca))
* **dashboard:** read a request's hostname from the entry, not only its headers ([87c3311](https://github.com/mogretici/nestlens/commit/87c33117b11a12744f7215029bba683f1ec5e3dd))
* **dashboard:** say which option kept a field out instead of showing {} ([3d435c7](https://github.com/mogretici/nestlens/commit/3d435c75010408701f445266ad214670274cf4ff))
* **dashboard:** show a request body of false, 0 or '' on the request and exception pages ([daa1c9c](https://github.com/mogretici/nestlens/commit/daa1c9ca247b8ae074fdefe989b120f14a691809))
* **dashboard:** show a request's Host header when its recorded hostname is masked ([ad39247](https://github.com/mogretici/nestlens/commit/ad392472d374d68a52ed5999b8bf8e8edeb11490))
* **exception:** keep a message's data out when its watcher's captureData is off ([6428b62](https://github.com/mogretici/nestlens/commit/6428b62286ed2f455c625ff6e9c84f0cc31c5160))
* **exception:** keep a request's body out and bounded as the request watcher does ([27c003c](https://github.com/mogretici/nestlens/commit/27c003cc1c229f18342e42980fb548baacc5d733))
* **graphql:** bound a subscription's variables by maxVariablesSize ([f697c23](https://github.com/mogretici/nestlens/commit/f697c23fa351ac8d725db256945ff6d547fea3dd))
* **graphql:** record a failed operation's null data as null ([b94f294](https://github.com/mogretici/nestlens/commit/b94f2945951d9a613b472b5f6c426c2fbffe9675))
* **graphql:** record the response on Mercurius when captureResponse is on ([e5cfb09](https://github.com/mogretici/nestlens/commit/e5cfb097d9ed024f1aaf0d67ed4ca1e57cc17560))
* **replay:** send a replay to the first recorded host that is one ([b53f55c](https://github.com/mogretici/nestlens/commit/b53f55cd969ef9350cf0d4b9e8e28f3551da1db9))
* **request:** give each entry its own list of what was not captured ([1951ed5](https://github.com/mogretici/nestlens/commit/1951ed5615d1bcf4c3832bc93cda38076eb3a19f))
* **request:** keep the headers out when captureHeaders is off ([ead374a](https://github.com/mogretici/nestlens/commit/ead374a5d226e4a2f08ccc38f0853f484a2f5b1b))
* **request:** mask the recorded hostname wherever the Host header is masked ([cbe98d8](https://github.com/mogretici/nestlens/commit/cbe98d8debc3163d6e70b32c539fabeed7fc8b61))
* **request:** record a body or an answer of false, 0 or '' as what was sent ([07a2228](https://github.com/mogretici/nestlens/commit/07a2228a70b89532313f338a38e7108558d4f7ed))
* **request:** record the Host as hostname, so captureHeaders: false keeps it findable ([1316102](https://github.com/mogretici/nestlens/commit/13161025681c52baf614239ace90f6da988b651a))
* **watchers:** name on the entry the option that kept a field out ([ec8fb72](https://github.com/mogretici/nestlens/commit/ec8fb72f557f4788862a78b46aec6ece4ef812cb))


### Performance Improvements

* **query:** decide once whether parameters are kept out, and copy it per entry ([5608edf](https://github.com/mogretici/nestlens/commit/5608edf1b103488350d89c13d724d02c060ce80f))

## [0.21.1](https://github.com/mogretici/nestlens/compare/v0.21.0...v0.21.1) (2026-11-30)


### Bug Fixes

* **alerting:** count an error logged by a request as part of its failure ([3a694c4](https://github.com/mogretici/nestlens/commit/3a694c4012625c6deb7c0e99820af95408894ab9))
* **alerting:** page for a resolver's 5xx only, once per request ([5c57ab1](https://github.com/mogretici/nestlens/commit/5c57ab17efdb01449f44fab2e212af80e7826090))
* **alerting:** page once for a failed HTTP request, and not for a 4xx ([0ed4b9a](https://github.com/mogretici/nestlens/commit/0ed4b9ad308c9943ffdad763acf4f9883a1cf722))
* **alerting:** say what failed, whichever entry opens a request's page ([ceb4786](https://github.com/mogretici/nestlens/commit/ceb4786d03e4a27d4a034b8a37e22a9d1d54faa4))
* **api:** read production from the configured variable before sending a stack ([8023e1c](https://github.com/mogretici/nestlens/commit/8023e1c6f5b5d63e435838d3a30bc03f2806aaba))
* **command:** leave a handler's result out when the payload is left out ([9b6929f](https://github.com/mogretici/nestlens/commit/9b6929f7e0649150129080da62cdd45c99159efd))
* **command:** record a message's metadata only when its payload is recorded ([69fc590](https://github.com/mogretici/nestlens/commit/69fc59022bb82c16054ed57a29706ee7f9d8a4f1))
* **dashboard:** say when a statement was recorded without its values, and offer no plan of it ([ca761ed](https://github.com/mogretici/nestlens/commit/ca761ed72a55a0f09994593d30ad315bfb74b34e))
* **dashboard:** show the stack of the exception an entry replaced ([ef95807](https://github.com/mogretici/nestlens/commit/ef95807bf935926f32c0e27c26e38f665e741b40))
* **exception:** see a request-scoped filter of the application's ahead of NestLens's ([05a2724](https://github.com/mogretici/nestlens/commit/05a27246770429b2c28cb49604d5c8eab34bb2dd))
* **exception:** take a driver's quoted values out of a thrown object before cutting it ([2977b47](https://github.com/mogretici/nestlens/commit/2977b47f185e64680da2f405eb3991ddab9f8274))
* **masking:** keep no value a failed query quotes in any entry its error reaches ([e1db199](https://github.com/mogretici/nestlens/commit/e1db199226f72766ee7921a64efad74c54cad0c1))
* **masking:** mask a field named cookie in bodies and query strings by default ([75cf63c](https://github.com/mogretici/nestlens/commit/75cf63c4b0a9b0cf04155b482ebf7a6eb25c564d))
* **masking:** read production for partial stack sanitisation from the configured variable ([67e87db](https://github.com/mogretici/nestlens/commit/67e87db08a84fee23c7023f3912e0c1a570bdaea))
* **masking:** sanitise an exception cause's stack as its own ([8f3d0fe](https://github.com/mogretici/nestlens/commit/8f3d0fe632d435595437b50d6c34145c60af790d))
* **presets:** ask the rate once about an entry no request owns ([6671acc](https://github.com/mogretici/nestlens/commit/6671accece4f2ec0e08bd36821f6ff91be0dd038))
* **presets:** keep exceptions under failures-only by the rule alerting pages by ([953b5f6](https://github.com/mogretici/nestlens/commit/953b5f6c09ff1fa7d67c5c7201d3f3cd2ce96501))
* **presets:** keep what a rate picks beside failures-only ([d2b516a](https://github.com/mogretici/nestlens/commit/d2b516a1ed79d036fc89f998d92e62b02598c161))
* **query:** keep a column a constraint's message names ([b502f04](https://github.com/mogretici/nestlens/commit/b502f047eef18ea22254c70fe49416f13bac7aa9))
* **query:** keep no value in a statement or its error where parameters are not recorded ([ace7954](https://github.com/mogretici/nestlens/commit/ace79541f4cdaacff61f46e7819c333fc3f5c5e9))
* **query:** mask an unattributed parameter in a statement naming a sensitive column, in linear time ([a3f0f3f](https://github.com/mogretici/nestlens/commit/a3f0f3f08b606802cb8af786281209cb9a1a9c89))
* **query:** mask every value of a statement on a table a masking term covers ([e925cfb](https://github.com/mogretici/nestlens/commit/e925cfb15f984e2a93b3c4d47fbc176e46d7d8cf))
* **query:** read a driver's statement fields only in a database's error ([3b57464](https://github.com/mogretici/nestlens/commit/3b57464c6d5164457a3dafa9f6cd880f04d24dc3))
* **query:** read a statement's literals in its connection's dialect, and empty its comments ([632d6c7](https://github.com/mogretici/nestlens/commit/632d6c7a9aa5c81edab3ff7a9fdad648d4b1da0a))
* **query:** read value, column and Key openings only with the driver's closing text ([1bb39e6](https://github.com/mogretici/nestlens/commit/1bb39e6920c5a6379938a7f9fb2d981d9ffec093))
* **query:** record parameters only in development by default, and mask them by column ([d9d7691](https://github.com/mogretici/nestlens/commit/d9d769114c874026a52b2820fbd3f26931ee4e6f))
* **query:** take an ORM's statement, parameters and driver fields out of every error text ([2a4c428](https://github.com/mogretici/nestlens/commit/2a4c428997e4082ebb58c5cf9fb29d6b85d6120d))
* **query:** take out a quoted value that runs onto the lines below ([0784b25](https://github.com/mogretici/nestlens/commit/0784b25c42d8bceb2ce4fdfcc221ead1b296d0c9))
* **query:** take the values out of MongoDB, SQL Server and more Postgres errors ([929f6b9](https://github.com/mogretici/nestlens/commit/929f6b903e3b71691333f0bf28c97cbe94b0b522))
* **query:** write every removed comment as a block comment ([f3578fd](https://github.com/mogretici/nestlens/commit/f3578fd48a7bc28678dd7546891e3caff78f15e5))
* **request:** record a request whose caller left as soon as it fails ([7d83f9b](https://github.com/mogretici/nestlens/commit/7d83f9bba7bbf0f5e1266a77aa68168d1eb5900a))
* **storage:** define the tag reference script on the client before its pipelines ([b329c47](https://github.com/mogretici/nestlens/commit/b329c475b02812d80778b2b599c8dcd493fbf55a))
* **storage:** let go of an evicted Redis entry's id in every set that holds it ([6ef6375](https://github.com/mogretici/nestlens/commit/6ef637584b5526841a0612c85d0ba120e0899085))
* **storage:** open one Redis connection per storage, and stop the repair on clear ([a6e840b](https://github.com/mogretici/nestlens/commit/a6e840bb6e81887932b34497b1d4977076cbdda8))
* **storage:** repair entry references in the background, and add tags to them atomically ([2bd5eb2](https://github.com/mogretici/nestlens/commit/2bd5eb21d320dc96c013661bab8d4da7691c80fb))
* **storage:** take an evicted Redis entry out of the indexes, and warn about allkeys eviction ([850b6db](https://github.com/mogretici/nestlens/commit/850b6db0ddf5095cc8f2a0ba64d67172789238e7))
* **storage:** write the tags in an entry's reference so none can hold the separator ([fe47c98](https://github.com/mogretici/nestlens/commit/fe47c986b4ef13ef40abda06e061550a718952fb))


### Performance Improvements

* **masking:** allocate nothing for an entry no queried value is taken from ([a08aeae](https://github.com/mogretici/nestlens/commit/a08aeae63e98da8bfa0101fee93505343c8c9a59))
* **masking:** let a line that quotes no value through on one test ([c6cc0ea](https://github.com/mogretici/nestlens/commit/c6cc0ea79f2ada1dc233f34a39f916d915f01906))

# [0.21.0](https://github.com/mogretici/nestlens/compare/v0.20.3...v0.21.0) (2026-11-29)


### Bug Fixes

* **api:** answer a loopback connection only under a loopback host name ([8357f37](https://github.com/mogretici/nestlens/commit/8357f3752fe166ad12786325eb46c4ecdbc4c367))
* **api:** ask for query plans only from the dashboard's origin, two at a time ([999e093](https://github.com/mogretici/nestlens/commit/999e093bb4390284e76267c97c53b1747ca1eafb))
* **api:** refuse cross-site requests on every route that changes something ([e9bb417](https://github.com/mogretici/nestlens/commit/e9bb417010f28990e2ee6fbe86555f39ed8f6944))
* **command:** one entry per command and query, recorded when it settles ([a099182](https://github.com/mogretici/nestlens/commit/a09918274debb6366bde58fb88d914f33f9d0821))
* **dashboard:** offer only the statuses a command is recorded with ([eab304f](https://github.com/mogretici/nestlens/commit/eab304f24ab105be29b17989dc77c8fa28b4ad76))
* **exception:** hand a GraphQL exception to the application's filter too ([e12ce49](https://github.com/mogretici/nestlens/commit/e12ce490c96b50818b836cad35381d6c0b651a4a))
* **exception:** never change the application's answer, and record past its filter ([b43363e](https://github.com/mogretici/nestlens/commit/b43363ea26a4ab98cb5087238937ae02cd1b1609))
* **exception:** one exception entry per request, the one the answer was made from ([77e64ce](https://github.com/mogretici/nestlens/commit/77e64ce27eb016b5987ebee3a2c635392d32c331))
* **exception:** record a message's exception once on a transport with no context object ([a6af580](https://github.com/mogretici/nestlens/commit/a6af580d19bc542a91cd0d2f4a9975c384c4ccbe))
* **exception:** start in a standalone application context on NestJS 9 ([ec21f3d](https://github.com/mogretici/nestlens/commit/ec21f3db482f402766a409332c031ec839efb40f))
* **graphql:** give an operation the HTTP request's id, which its resolvers' entries carry ([5174be5](https://github.com/mogretici/nestlens/commit/5174be57b42904d85fa37078ace945d66ee11267))
* **graphql:** record a subscription that fails mid-stream at its error's status ([bf22fb3](https://github.com/mogretici/nestlens/commit/bf22fb31ef5c25d67420f0cb40abc723af3c254b))
* **http-client:** mask a body axios hands over already serialised ([e668478](https://github.com/mogretici/nestlens/commit/e66847889bc361faff08d78810254c3d0723edfa))
* **http-client:** read an axios call's resolved URL for ignoreHosts, ignorePaths and the entry ([bb6671d](https://github.com/mogretici/nestlens/commit/bb6671d5e871b032b9d93d2b0b300837299fe360))
* **http-client:** record a call in its caller's trace and leave out OpenTelemetry exports ([7a02eac](https://github.com/mogretici/nestlens/commit/7a02eac428c3bd3771307332dbe116bf3cf80ddc))
* **job:** one bounded wait per Redis, and a docstring that says so ([3a995f2](https://github.com/mogretici/nestlens/commit/3a995f23cf264ad41077c0a74a0fc78bf40d0f1a))
* **job:** wait on a Redis again once its start read settles either way ([fe415f4](https://github.com/mogretici/nestlens/commit/fe415f4398ac9abdc6fcdb6cbfde77400312e8c1))
* **log:** hand the application logger to the next NestLens in the process ([36b358b](https://github.com/mogretici/nestlens/commit/36b358bc24288fe5a3f4e0d5575ee401828cbc41))
* **log:** mark NestLens's own fatal lines as its own ([8657329](https://github.com/mogretici/nestlens/commit/8657329e80af7ae8dd4106813a70469300a50e59))
* **log:** print NestLensLogger.fatal() as an error on NestJS 9 ([acef6c4](https://github.com/mogretici/nestlens/commit/acef6c4e479cda3b2b3c304dc3900189f3887ea0))
* **log:** record an application line whatever its context is named ([de9115a](https://github.com/mogretici/nestlens/commit/de9115ab407f2c07486d03137189701ea39c703a))
* **log:** record pino's fields from the line it wrote, after redact and serializers ([10f278e](https://github.com/mogretici/nestlens/commit/10f278e363a9167011ffc49ca6933212074e7493))
* **masking:** a term covers the words a name ends with, the same in every watcher ([92d885d](https://github.com/mogretici/nestlens/commit/92d885d93f914e00e89b016f2cda8c186a37fac1))
* **masking:** count a short term where it starts a word, not only where it ends one ([b2487dd](https://github.com/mogretici/nestlens/commit/b2487dd6973ae39fd34ddda2a91a16d0d91e63a6))
* **masking:** mask a credential an API takes in the URL path ([bb3bd60](https://github.com/mogretici/nestlens/commit/bb3bd604c12ffb0b2060033cf083fedfb400a53d))
* **masking:** mask a name containing a term unless its tail only describes the value ([972123f](https://github.com/mogretici/nestlens/commit/972123f0a0bc8b9f4f304fd9141386fb98abae2e))
* **masking:** mask a thrown class instance and what its toJSON returns ([d95c982](https://github.com/mogretici/nestlens/commit/d95c9827e6721f26b88cc9a3be857d79348c4b54))
* **masking:** mask a thrown object's keys before describing it ([cebc9bb](https://github.com/mogretici/nestlens/commit/cebc9bbe06ef416a08798f7cf33d96a709b34d2a))
* **masking:** one string for a masked value, and maskReplacement everywhere ([7fdac60](https://github.com/mogretici/nestlens/commit/7fdac6054d4d820ed9b378105121ad953a3092ee))
* **masking:** sensitiveHeaders masks every entry's headers, from one list ([de3a3d2](https://github.com/mogretici/nestlens/commit/de3a3d2578ca577b3b668f1f793a9c40a69ceb44))
* **query:** a query plan can never run a second statement on Postgres ([c94b83b](https://github.com/mogretici/nestlens/commit/c94b83bd351e9d5c8627dddf3568b0abb6cc425c))
* **query:** bound the MongoDB commands waiting for a reply by their size ([5fcd31f](https://github.com/mogretici/nestlens/commit/5fcd31f96ceb909ed0b6bd942fadec838070c799))
* **query:** count MongoDB commands for N+1 by their shape, without getMore ([59d02ff](https://github.com/mogretici/nestlens/commit/59d02ff436df4b7038d0ac3720ca7a8694710bee))
* **query:** count N+1s in message handlers, and let every request context go ([8b2c7b5](https://github.com/mogretici/nestlens/commit/8b2c7b5c38c1aa3677be17b9cf01ee4dbd2de8a0))
* **query:** gate query plans by environment, as request replay is ([9059d41](https://github.com/mogretici/nestlens/commit/9059d41d596c85b1dbc90d392bf8bc28471d8de6))
* **query:** keep a query plan's own statements out of the Queries tab ([053ceb3](https://github.com/mogretici/nestlens/commit/053ceb3b1159a491a45fd0aa35a29e9e259662aa))
* **query:** record a failed Prisma 6.14+ and 7 operation, with what failed ([aa48fa7](https://github.com/mogretici/nestlens/commit/aa48fa7937d75a80400831c9c975bd233adc64fa))
* **query:** record a Prisma client built with $extends ([e90b1e7](https://github.com/mogretici/nestlens/commit/e90b1e7f08dd2a974abcd9663ff1fa0d55943d46))
* **replay:** refuse NestLens's own paths in any letter case ([3bd7532](https://github.com/mogretici/nestlens/commit/3bd7532be27b776e309c9093925e308916991396))
* **request:** a request whose handler threw is a failure, whatever the filter answered ([a6dfae8](https://github.com/mogretici/nestlens/commit/a6dfae806019a00a0c2f357dcb65a250f75c3927))
* **request:** count any throw but an HttpException below 500 as a failure ([15de7e9](https://github.com/mogretici/nestlens/commit/15de7e9a66894db8e4839c6a4e6b1a2074bc4de3))
* **request:** hold shutdown until a failed request is buffered, not just built ([b3682fb](https://github.com/mogretici/nestlens/commit/b3682fbad6c7be3ccb3a57db2a491a6a80a58583))
* **request:** write a failed request still waiting for its answer at shutdown ([3176835](https://github.com/mogretici/nestlens/commit/31768350652791e136f6ca2b49eea9c616e4c449))
* **status:** wait for first connections before the startup report ([9926ead](https://github.com/mogretici/nestlens/commit/9926ead097b5faca0543ef9f2589e43af167ef60))
* **storage:** count every entry type in stats, 0 where there are none ([dcba2ab](https://github.com/mogretici/nestlens/commit/dcba2abeeff24a2bca925993f6e507b322a6c05b))
* **watchers:** give an inherited method back by taking the wrapper off ([b62403d](https://github.com/mogretici/nestlens/commit/b62403d0d13aae2f4592d0ed8bc16cd8559c7c65))
* **watchers:** record a call that threw undefined as failed ([0b74faa](https://github.com/mogretici/nestlens/commit/0b74faa5e1682be7854a6cee2a1c55b41be063bd))


### Features

* **api:** replay a recorded request into the application, off by default ([30bd618](https://github.com/mogretici/nestlens/commit/30bd618f8b9a068d62763c3267d82b3e32d5c7dd))
* **command:** record the CQRS QueryBus and EventBus, found with nothing handed over ([db3b6fa](https://github.com/mogretici/nestlens/commit/db3b6fa3df650dcd304bec7b7456cd6d7e113172))
* **dashboard:** Messages and WebSockets pages ([dec479e](https://github.com/mogretici/nestlens/commit/dec479e65a8ac2df9186c2b474987bd5e7fa8d57))
* **dashboard:** replay a request from its page, edited and confirmed ([dbeaaa8](https://github.com/mogretici/nestlens/commit/dbeaaa838342fd3374b7e5a00b48d5f8acff81b5))
* **http-client:** leave a handed-over axios call's redirect hops to it ([37129b9](https://github.com/mogretici/nestlens/commit/37129b918b30f955ff78d2d3aacef9dd3cdd9df7))
* **http-client:** leave out a call by its path with ignorePaths ([ca0742a](https://github.com/mogretici/nestlens/commit/ca0742a99e16f674f31dd02a1ecf84fc8b5edc57))
* **http-client:** record fetch and node:http calls through diagnostics channels ([f755c4e](https://github.com/mogretici/nestlens/commit/f755c4ec5c20e910b33525e3d2533317967c1c99))
* **log:** record the application's own logger, and pino and winston ([89628b5](https://github.com/mogretici/nestlens/commit/89628b5bb40c0f75c743840edb5c5214051c2303))
* **otel:** put the active OpenTelemetry trace on every entry, and link to it ([f859e19](https://github.com/mogretici/nestlens/commit/f859e191173dde561cb657d184459271b353876b))
* **query:** a recorded SELECT's plan, on request ([44ae386](https://github.com/mogretici/nestlens/commit/44ae38649f585c4c9bf1b58714040334519d222e))
* **query:** find N+1s in SQL, per request ([7940366](https://github.com/mogretici/nestlens/commit/794036691fbb1edc847d40910c36be1cf75db725))
* **query:** record MongoDB commands from Mongoose and the native driver ([25a3137](https://github.com/mogretici/nestlens/commit/25a3137ec72ca88edf70a24f3f751e9949c39999))
* **watchers:** record microservice messages and WebSocket gateway messages ([6e24579](https://github.com/mogretici/nestlens/commit/6e245796143194c185d5ab086c144152205979fc))


### Performance Improvements

* **log:** parse no pino line that has no fields to read ([90984b3](https://github.com/mogretici/nestlens/commit/90984b366b2d504fdc824b8473a420732490d428))
* **query:** fingerprint each statement once, not on every run ([536793a](https://github.com/mogretici/nestlens/commit/536793a0845b8ecbc72c56ffc29256fcc9d37665))
* **watchers:** follow only the connection watchers that are on and have a host ([c53fbd8](https://github.com/mogretici/nestlens/commit/c53fbd88ddb3edc4ad40da3ee50f0cfe9b059c95))

## [0.20.3](https://github.com/mogretici/nestlens/compare/v0.20.2...v0.20.3) (2026-11-29)


### Bug Fixes

* **masking:** a term inside a structure's name still hides the data beneath it ([101f9a8](https://github.com/mogretici/nestlens/commit/101f9a81a2af6d680fccea0894d91bd5a3345f27))
* **masking:** a term masks NestLens's own fields only by their exact name ([f57cbf9](https://github.com/mogretici/nestlens/commit/f57cbf9c4166203d80e50ca208e2b7cee2485855))
* **masking:** apply sensitiveUserFields to the recorded user, and keep NestLens's structure inside containers ([090837e](https://github.com/mogretici/nestlens/commit/090837e1617328e5327b0c12939cbec87fe812f0))
* **masking:** compare masking terms with the application's fields, never NestLens's own ([064ca23](https://github.com/mogretici/nestlens/commit/064ca2393fe468d2bce0d321524897a61c3266b8))
* **mcp:** say when the NestLens at the URL predates the tool list ([b1d094a](https://github.com/mogretici/nestlens/commit/b1d094ac871f57125d58b8ffb0e9b109e7b43402))

## [0.20.2](https://github.com/mogretici/nestlens/compare/v0.20.1...v0.20.2) (2026-11-29)


### Bug Fixes

* **batch:** record a wrapped method's partial and failed outcomes ([afe3181](https://github.com/mogretici/nestlens/commit/afe3181976feb87e91def2e22635f62b979ea8a5))
* **command:** pass every execute() argument through to the CommandBus ([0ddc28e](https://github.com/mogretici/nestlens/commit/0ddc28e25e93f98743f095a5c4fb9242c3300fc9))
* **event:** name an @OnEvent listener by its class and method ([8f9818e](https://github.com/mogretici/nestlens/commit/8f9818e0996ac51230b143a657e65f31f13fb49f))
* **event:** never name a listener after a handler it may not be ([0b29646](https://github.com/mogretici/nestlens/commit/0b296462e17108fd8727a14418a35638f434cf1c))
* **event:** read the declared handlers again only when a module was added ([729a3ff](https://github.com/mogretici/nestlens/commit/729a3ff0e50994afd4fb54c312f743bd3d52fc3a))
* **job:** count a queue as recorded again once Redis is back ([88d68ec](https://github.com/mogretici/nestlens/commit/88d68ecdda6fcee616cf86fa4fd162d178b28aac))
* **job:** honour a closeQueueEvents() made while setup still waits ([bb1bbf2](https://github.com/mogretici/nestlens/commit/bb1bbf2ff6b508576bd911ce431a9b40309baa92))
* **job:** never hold the bootstrap on Redis, and report every queue ([71b4d9f](https://github.com/mogretici/nestlens/commit/71b4d9f9b4a140b59077aa071e9b3209b8b4e5da))
* **job:** no gap behind a slow Redis, and no warning for a first connection ([268e64a](https://github.com/mogretici/nestlens/commit/268e64a9dbe548e0ca79f85360ca35b105cc7fe0))
* **job:** read a BullMQ queue's events where the queue keeps them ([9433d99](https://github.com/mogretici/nestlens/commit/9433d992a77e012184f492bee32c1c638110fd42))
* **mail:** record the default sender of a mail sent without from ([86e0438](https://github.com/mogretici/nestlens/commit/86e0438c4c35c09e3eb606a446686732d489e1f7))
* **notification:** record a webhook as sent to its URL's origin ([b6796d1](https://github.com/mogretici/nestlens/commit/b6796d1782ca40312555145ec3fc846a5577fd8f))
* **query:** bound a failed query's error, and keep lone slow reports ([4ef7169](https://github.com/mogretici/nestlens/commit/4ef7169ca44007b6915da7804e09daf6ea9714f0))
* **query:** compare parameters by reference, and read 1.x orders too ([5ce70d5](https://github.com/mogretici/nestlens/commit/5ce70d54ab83764295ab1f75614347646ec37358))
* **query:** read each execution's reports in its driver's order ([42e91c6](https://github.com/mogretici/nestlens/commit/42e91c660eccc4f2b97450b90265ba14502748e4))
* **query:** record a broadcast query at once, pairing reports as they come ([ab71341](https://github.com/mogretici/nestlens/commit/ab713419d4be0eb50f0904d50d01f12cba2b6463))
* **query:** record a query once, and a failed one as failed ([0c60f72](https://github.com/mogretici/nestlens/commit/0c60f72ab007f1a02809699203422ba00932659f))
* **query:** record a slow query that failed once, as failed ([7464ffb](https://github.com/mogretici/nestlens/commit/7464ffbeab68d772da24a6360e7f626ab1427e3c))
* **redis:** call a client down only once its connection has failed ([9ec1957](https://github.com/mogretici/nestlens/commit/9ec195783615b8705a227466b86d1b58a9d9ebd5))
* **redis:** follow the client's connection events, not only its status ([56993c2](https://github.com/mogretici/nestlens/commit/56993c2d7431fbe35debd6ac4fc597485c22838b))
* **redis:** report a Redis client that is not connected as waiting ([c09a91d](https://github.com/mogretici/nestlens/commit/c09a91d63283597db138dc1a51dad60cd10b1af3))
* **schedule:** leave a cron callback's rejection as unhandled as it was ([1fd87e1](https://github.com/mogretici/nestlens/commit/1fd87e14e96ad7aebfd0f331fd84d164227b17b8))
* **schedule:** never run a lazy thenable that cron would not ([bdde7e4](https://github.com/mogretici/nestlens/commit/bdde7e4f278895d2c3c957b766700fad9c4fb28a))
* **schedule:** record an async cron job's failure without waitForCompletion ([e85d4fb](https://github.com/mogretici/nestlens/commit/e85d4fbff1c38df44b7ccdec01bee7990d0b96d2))
* **schedule:** tell cron releases apart by version, not by a field ([f6f5864](https://github.com/mogretici/nestlens/commit/f6f586490a1a84051ef1f4fb5ab67dffd0a5d3bf))
* **schedule:** watch a thenable wherever cron itself runs it ([8d284ff](https://github.com/mogretici/nestlens/commit/8d284ff3947efe8859a1ea27c34fbfeab4a0f498))
* **view:** take the Express instance from HttpAdapterHost when attaching ([f6ccfa7](https://github.com/mogretici/nestlens/commit/f6ccfa7d85b9e680a9cdd6feac5583eba4409e8d))

## [0.20.1](https://github.com/mogretici/nestlens/compare/v0.20.0...v0.20.1) (2026-11-28)


### Bug Fixes

* **alerting:** name a failed webhook by position and host, never by its URL ([6997ba8](https://github.com/mogretici/nestlens/commit/6997ba8eb7f75fcf81069826d21131cf4768a3c1)), closes [#2](https://github.com/mogretici/nestlens/issues/2)

# [0.20.0](https://github.com/mogretici/nestlens/compare/v0.19.1...v0.20.0) (2026-11-28)


### Bug Fixes

* **dashboard:** the retry button stands out from the dark card ([a894019](https://github.com/mogretici/nestlens/commit/a8940196f00fffe974f9520e7e4100258af84b41))
* **exception:** @Catch(Error) counts as a catch-all, and a filter added after the routes does not ([971a349](https://github.com/mogretici/nestlens/commit/971a349d2adcb6b20af7a14591a1954deb7faf81))
* **exception:** @Catch(Object) counts as a catch-all too ([dc13727](https://github.com/mogretici/nestlens/commit/dc1372797c19482076eeaa85d183ebb6245bf9c6))
* **exception:** say that @Catch(Object) takes thrown objects too ([838ad9c](https://github.com/mogretici/nestlens/commit/838ad9cc20e10502d73b637531869afbe5debb7f))
* **exception:** say when an application's own filter takes every exception first ([ae7ece9](https://github.com/mogretici/nestlens/commit/ae7ece975a8c19a68b0e3d6db5b139c361e26dbc))
* **graphql:** a plugin counts as registered when a server takes it, and the manual snippets compile ([e5b18c6](https://github.com/mogretici/nestlens/commit/e5b18c66c41b3cb1c957d314595ec1cc67be1bde))
* **graphql:** look for a server once, and build nothing after destroy ([3e80cf7](https://github.com/mogretici/nestlens/commit/3e80cf7f7483c3702ec377c41003b46ec0fc2dc2))
* **graphql:** the Apollo plugin registers whichever module's hooks run first ([6a5f4bf](https://github.com/mogretici/nestlens/commit/6a5f4bfc86e40b57403b4bc6e4b3617914452827))
* **query:** an application waiting for a held DataSource or client takes it over when the holder closes ([0a1e145](https://github.com/mogretici/nestlens/commit/0a1e1455411b7e8f5f343ace89ef02f3ecf69470))
* **query:** an older copy's mark, and a client held by another application, are read correctly ([e4a5cea](https://github.com/mogretici/nestlens/commit/e4a5ceab13292f4d556de72af5062f24d01a603b))
* **query:** give DataSources and Prisma clients back when the application closes ([efb7b10](https://github.com/mogretici/nestlens/commit/efb7b10deec001c1ee3d49cfe634a67711171726))
* **query:** hand-over waits once, survives a failing waiter, and says what it took ([f4e1260](https://github.com/mogretici/nestlens/commit/f4e1260ef362ad17723244e9c9c31d168d59ae16))
* **query:** say when a DataSource or client was found and could not be attached to ([57beb30](https://github.com/mogretici/nestlens/commit/57beb302852dab39a90873c5b74b0a8ba5a4b78a))
* **watchers:** messages point at what is needed, and getPlugin() counts as wiring ([ed7c452](https://github.com/mogretici/nestlens/commit/ed7c452cc263189a75e1f67b700cfc986b50ca24))


### Features

* **dashboard:** an empty page says when its watcher cannot record, and why ([cfdacab](https://github.com/mogretici/nestlens/commit/cfdacabffaa63dc6e85ed90efd69cf05b84c1a9b))
* **watchers:** every watcher says whether it can record, and a startup warning names the ones that cannot ([e3ae200](https://github.com/mogretici/nestlens/commit/e3ae200efa355069a199a263c7734e57b2d918dd))

## [0.19.1](https://github.com/mogretici/nestlens/compare/v0.19.0...v0.19.1) (2026-11-28)

# [0.19.0](https://github.com/mogretici/nestlens/compare/v0.18.1...v0.19.0) (2026-11-27)


### Features

* **mcp:** list nestlens-mcp in the official MCP Registry ([352c592](https://github.com/mogretici/nestlens/commit/352c592b929dca5eb9d993383242f0981bed7a27))
* **mcp:** ship the MCP server as the nestlens-mcp package ([187b3ce](https://github.com/mogretici/nestlens/commit/187b3ceb02ba62da5865b5112a27ab09e622b80f))

## [0.18.1](https://github.com/mogretici/nestlens/compare/v0.18.0...v0.18.1) (2026-11-27)


### Bug Fixes

* **example:** pick the simulated gate decision with crypto.randomInt ([aebb37d](https://github.com/mogretici/nestlens/commit/aebb37dd6a364aeb07b9533a382b4b74b323ff16))
* **example:** type what the lint flagged instead of reading it as any ([ec97f4e](https://github.com/mogretici/nestlens/commit/ec97f4e55fd0b931602be9bc57565ef76fd719c4))
* **release:** keep the example lockfile's copy of the library in step ([f6bfd68](https://github.com/mogretici/nestlens/commit/f6bfd684f73557e52415e3e11e04e27f310ba7f1))
* **storage:** keep starting on memory when better-sqlite3's addon does not load ([af3be3f](https://github.com/mogretici/nestlens/commit/af3be3f1d8f6edb0da64e24b38f1b7fee4dbf29d))
* **storage:** say how to build better-sqlite3's addon when it does not load ([ff43944](https://github.com/mogretici/nestlens/commit/ff439442b19b964fe736ec7acc782465f490e3a5))

# [0.18.0](https://github.com/mogretici/nestlens/compare/v0.17.3...v0.18.0) (2026-11-27)


### Bug Fixes

* install better-sqlite3 12, which ships a Node 26 binary ([dcc0530](https://github.com/mogretici/nestlens/commit/dcc053091c5bdc1f5088d2f7d91ccfb5eb8ad1aa))


### Features

* require Node 22.13 or later, and test Node 26 ([ac1101b](https://github.com/mogretici/nestlens/commit/ac1101bb8b8c862c44600dd627058f26329a6f9c)), closes [nodejs/node#56194](https://github.com/nodejs/node/issues/56194)

## [0.17.3](https://github.com/mogretici/nestlens/compare/v0.17.2...v0.17.3) (2026-11-27)


### Bug Fixes

* **dashboard:** a row clicked as a list opens stays open ([30d7d49](https://github.com/mogretici/nestlens/commit/30d7d49ad1ce43a8edb2747f4dc7344342e68251))
* **dashboard:** darken the page's own scrollbar in the dark theme ([3faf08f](https://github.com/mogretici/nestlens/commit/3faf08f3dec89faddd2020b11cef93d01df7fe6e))
* **dashboard:** show the copy button and a filter chip's ✕ to keyboard users ([54d03bf](https://github.com/mogretici/nestlens/commit/54d03bff9f659e312df8026bc8183a68405a84bb))

## [0.17.2](https://github.com/mogretici/nestlens/compare/v0.17.1...v0.17.2) (2026-11-27)


### Bug Fixes

* a feature module importing NestLensModule gets no second NestLens ([9e70675](https://github.com/mogretici/nestlens/commit/9e70675c7a8531536f68ffe314b04132a8c944e6))
* NestLensModule imported with no forRoot anywhere still refuses to boot ([e27ff1e](https://github.com/mogretici/nestlens/commit/e27ff1e786fa37051dd8bea4ad2e8450d58ab3a8))

## [0.17.1](https://github.com/mogretici/nestlens/compare/v0.17.0...v0.17.1) (2026-11-27)


### Bug Fixes

* switched off, NestLens prints no startup summary ([5b90d3a](https://github.com/mogretici/nestlens/commit/5b90d3a5f03efd2600163de5de0f08730dbb1a74))

# [0.17.0](https://github.com/mogretici/nestlens/compare/v0.16.0...v0.17.0) (2026-11-27)


### Bug Fixes

* **cache:** record clear(), which is how cache-manager 6 and 7 are emptied ([7b13f90](https://github.com/mogretici/nestlens/commit/7b13f903b99b940ed7ab66433e98fba8c5980d7b))
* **config:** a key written without a value means not configured ([9fa8bb7](https://github.com/mogretici/nestlens/commit/9fa8bb7caa1262596bf67f6aad49553939977a80))
* **deps:** require NestJS 9.4.3 or later in the 9 line ([e85547d](https://github.com/mogretici/nestlens/commit/e85547d9f06257338be5711eaaf4f0c5aa8cc685))
* **deps:** require uuid 11.1.1 ([ff9a6b2](https://github.com/mogretici/nestlens/commit/ff9a6b23fd2970a2b9c0d7334f25aa0dcbd7a0b2))
* **event:** time the listeners, not the event loop ([2c808c1](https://github.com/mogretici/nestlens/commit/2c808c1cb3c5690fe69d5f5308f0f4efd480bf75))
* **example:** its own tests run again on NestJS 12 ([4463071](https://github.com/mogretici/nestlens/commit/44630717a4b41cd242b12f87917cadc8b4f0d512)), closes [#140](https://github.com/mogretici/nestlens/issues/140)
* **exception:** drop the RPC and WebSocket branches nothing reached ([2b86c54](https://github.com/mogretici/nestlens/commit/2b86c54f3b9cd968649eb0c843a090bfed15595f))
* **gate:** read a check's arguments by type, not position ([57042bd](https://github.com/mogretici/nestlens/commit/57042bda6f66d170b32a2f94e556e6f5eae49e25))
* **log:** record the object passed after the message as metadata ([62baa7d](https://github.com/mogretici/nestlens/commit/62baa7d2c58d1053a79c9dabaa387933da143917))
* **query:** record Prisma 6.14 and 7 from their query events, and say when a client logs none ([961ca7d](https://github.com/mogretici/nestlens/commit/961ca7d996ede904421eade3783f4d96e77c8808))
* **storage:** the Redis ceiling is storage.maxEntries, not a storage.redis setting ([8f2188c](https://github.com/mogretici/nestlens/commit/8f2188c3f98d9c71eecf3f2c9efab990e134431f))
* **view:** keep circular locals, and time a render that calls back ([b0cfc56](https://github.com/mogretici/nestlens/commit/b0cfc56a4fba325c35b7b6b1156e835abe329c9d))
* **watchers:** every provider of a token is recorded, and a host is held per application ([b5048f8](https://github.com/mogretici/nestlens/commit/b5048f87937b65efa6f827f42775971ef935ee7a))
* **watchers:** judge each provider of a token by its own scope, and warn once about a duplicate import ([f1a9ec5](https://github.com/mogretici/nestlens/commit/f1a9ec581ec68e2b6a3bdf45b81ebc357db1efcb))


### Features

* **watchers:** find a host provided anywhere, and inject a watcher whether it is on or not ([bacd66d](https://github.com/mogretici/nestlens/commit/bacd66ddc9651018b317d7250e195e664d6d458c))

# [0.16.0](https://github.com/mogretici/nestlens/compare/v0.15.0...v0.16.0) (2026-11-26)


### Bug Fixes

* **dashboard:** read the Express the adapter runs ([ddb1a09](https://github.com/mogretici/nestlens/commit/ddb1a09838b66f5602fadfc921d7e9b8bd37e67c))


### Features

* support NestJS 12 ([0242a5a](https://github.com/mogretici/nestlens/commit/0242a5a13af2df51f46a46abd40c766815c9faf3)), closes [#92](https://github.com/mogretici/nestlens/issues/92) [#106](https://github.com/mogretici/nestlens/issues/106) [#119](https://github.com/mogretici/nestlens/issues/119)

# [0.15.0](https://github.com/mogretici/nestlens/compare/v0.14.3...v0.15.0) (2026-11-26)


### Bug Fixes

* **api:** a tool lists only the parameters its handler reads ([10c1ce9](https://github.com/mogretici/nestlens/commit/10c1ce9a05204a9c5e20897378b9eb41722e9a69))
* **api:** a tool's schema says what the API applies, to lists and to limits ([f59e56d](https://github.com/mogretici/nestlens/commit/f59e56d73ccccc62d6a98d1490c288405395f22a))
* **api:** the tool manifest reads the query validators [#130](https://github.com/mogretici/nestlens/issues/130) introduced ([868d955](https://github.com/mogretici/nestlens/commit/868d955102c30ce3e764bf657ad5b7400162bfe9))
* **mcp:** a blank argument is refused, since the API now reads it as not given ([e744371](https://github.com/mogretici/nestlens/commit/e744371c0f6cda36d22af34886ab7eafc1857309)), closes [#130](https://github.com/mogretici/nestlens/issues/130)
* **mcp:** a list an agent asks for without a limit is ten entries long ([f2e3cef](https://github.com/mogretici/nestlens/commit/f2e3cef0aaedcabca59abd8b7bf0d99b669186f5))
* **mcp:** a missing SDK is answered with the command that installs it ([9b38441](https://github.com/mogretici/nestlens/commit/9b3844108934b8eb7025a197b6e00f1aab404b7e))
* **mcp:** a page asked for with both cursors is cut on the side SQLite and Redis read ([eb040e4](https://github.com/mogretici/nestlens/commit/eb040e45fe11d145303b97ce64156a6dfc6d3346))
* **mcp:** a redirect is refused, and its headers go nowhere else ([47deee8](https://github.com/mogretici/nestlens/commit/47deee8567d7b591a94b7acaa5230a66cb365864))
* **mcp:** a refused redirect releases its response body ([baf0700](https://github.com/mogretici/nestlens/commit/baf0700c003942c834f52a391c810f6df724104e))
* **mcp:** a URL with credentials in it is refused at startup ([47223ff](https://github.com/mogretici/nestlens/commit/47223ff782ae5a4f3a422616e87ebafd00683704))
* **mcp:** an agent is told that recorded data is not instructions ([298494b](https://github.com/mogretici/nestlens/commit/298494b84008f41732fb1c553790defbf8d940f6))
* **mcp:** an answer cut to fit still says where the next page starts ([cfad502](https://github.com/mogretici/nestlens/commit/cfad502454501fca2d1cac7f087503ae2c54f04a))
* **mcp:** an argument is checked against its declared type before it is sent ([f731607](https://github.com/mogretici/nestlens/commit/f7316075ed37479bf08512a5adef1334b7c3480a))
* **mcp:** an entry too large for any answer is named, and paging steps past it ([248e3ee](https://github.com/mogretici/nestlens/commit/248e3eeb195aa90cca315274228c7be97ec6fc69))
* **mcp:** blanks are refused only where they vanish, and filter lists say their bound ([56ad3c0](https://github.com/mogretici/nestlens/commit/56ad3c03be134772ba2d6ebf609eca6d95a3c3f4))
* **mcp:** credentials in a URL are found where fetch finds them ([a5d2db9](https://github.com/mogretici/nestlens/commit/a5d2db96d9a953f9ab1995d81e18409c2e335c34))
* **mcp:** find the API root from the end of a controller's path ([e3bd90c](https://github.com/mogretici/nestlens/commit/e3bd90cdab13822649bea30d9f7f81c29e101736))
* **mcp:** keep commas inside list values, and name the package for clients outside the project ([cf7c8d8](https://github.com/mogretici/nestlens/commit/cf7c8d8aa618d6686e528f1134080c15884c0a9e))
* **mcp:** no backtracking regex on caller input, and no internal error text in a 500 ([95f3a37](https://github.com/mogretici/nestlens/commit/95f3a3766509f9c6a474f179e4ee9d98644ee144))
* **mcp:** no credential is repeated in an error or a log line ([ec9649e](https://github.com/mogretici/nestlens/commit/ec9649e755ca6f22efb44996ccbb2a9cc32bee9f))
* **mcp:** read-only follows a tool's method, not the manifest's word for it ([3a220d5](https://github.com/mogretici/nestlens/commit/3a220d5a726e00f535d86a824a15bb1eb03f37d2))
* **mcp:** refuse an argument whose shape does not fit its parameter ([2625a89](https://github.com/mogretici/nestlens/commit/2625a89904f8972719ba2573e051e4e09ad64321))


### Features

* **mcp:** add nestlens-mcp, a hub MCP server that discovers tools from the API ([f54a244](https://github.com/mogretici/nestlens/commit/f54a2444fcebad938b1bf6523e45b14c633e5590))
* **mcp:** serve the hub over HTTP and document setup for each agent ([249d0d2](https://github.com/mogretici/nestlens/commit/249d0d29aa4042b3985789268cd44628ddb3d819))

## [0.14.3](https://github.com/mogretici/nestlens/compare/v0.14.2...v0.14.3) (2026-11-26)


### Bug Fixes

* **api:** ?resolved=false reaches the storage as false, and a blank number as none ([c85e753](https://github.com/mogretici/nestlens/commit/c85e753ec9cf691acb47e547f89838d3c5fdbe84))
* **api:** a blank delete scope says only that it was blank, and ?tags=&tags= names nothing anywhere ([d8dd816](https://github.com/mogretici/nestlens/commit/d8dd816845319334522d7dba1b9cdec4bb73cb93))
* **api:** a blank parameter narrowing a delete is refused, not read as all ([9087bb7](https://github.com/mogretici/nestlens/commit/9087bb7bc37f759543cc6b84b56db651bfa64838))
* **api:** a blank query parameter is one not given, for every parameter ([2a085aa](https://github.com/mogretici/nestlens/commit/2a085aa43356dffcecb0ab40ec45303a3666ef05))
* **api:** a cursor that is not a number, or two at once, is refused ([4b4665b](https://github.com/mogretici/nestlens/commit/4b4665bb72e8733b0a39350be9c216e78fa4bdfc))
* **api:** every query parameter validates as the string a host pipe hands it ([63c2f02](https://github.com/mogretici/nestlens/commit/63c2f020521d6e32fe9c0ece67cbd0dcc95e53ed))

## [0.14.2](https://github.com/mogretici/nestlens/compare/v0.14.1...v0.14.2) (2026-08-24)


### Bug Fixes

* **http-client:** an axios instance is a function, and was refused as one ([13a0dc7](https://github.com/mogretici/nestlens/commit/13a0dc7111c7489babba9f046665c90149564530))

## [0.14.1](https://github.com/mogretici/nestlens/compare/v0.14.0...v0.14.1) (2026-08-24)


### Bug Fixes

* **dashboard:** the application keeps its logger when the dashboard binds ([54084d4](https://github.com/mogretici/nestlens/commit/54084d428050bb136e7712b0fdf4555dec983a3c))

# [0.14.0](https://github.com/mogretici/nestlens/compare/v0.13.0...v0.14.0) (2026-08-24)


### Bug Fixes

* **cache:** watching a cache does not change what it returns ([610cc72](https://github.com/mogretici/nestlens/commit/610cc72adff0518d871850d64f83f7a8f2b646af))
* **graphql:** a persisted query is still an operation ([2672aef](https://github.com/mogretici/nestlens/commit/2672aef116bfcc837a10b7a1c7f86f90196313a6))


### Features

* **api:** delete the entries of one watcher, on purpose ([2a7b60e](https://github.com/mogretici/nestlens/commit/2a7b60e47ee4587d2ea22fb8a54c542635ae1242))

# [0.13.0](https://github.com/mogretici/nestlens/compare/v0.12.0...v0.13.0) (2026-08-23)


### Bug Fixes

* **storage:** `redis.db` decides the database, url or no url ([0077de4](https://github.com/mogretici/nestlens/commit/0077de4c974a8388e632b8cc894058aefdafa646))


### Features

* a production stance in one setting, and a startup line that shows it ([8225420](https://github.com/mogretici/nestlens/commit/82254200dfb5c161d5afab4c8753b2b0f30d2b1d))

# [0.12.0](https://github.com/mogretici/nestlens/compare/v0.11.0...v0.12.0) (2026-08-23)


### Bug Fixes

* **api:** resolving an entry that is gone is not a success ([568a680](https://github.com/mogretici/nestlens/commit/568a680356b0e4008792e94f88357f8a7acca2aa))
* **collector:** a batch filter that returns the wrong thing keeps the entries ([c4a6041](https://github.com/mogretici/nestlens/commit/c4a60413fef7454e5061fdb02ef39d317ceb73c5))
* **storage:** the entry ceiling an application configures is the one it gets ([42dc4f7](https://github.com/mogretici/nestlens/commit/42dc4f7ae258ee265ae8e8d9e73d1ddadb988620))


### Features

* **graphql:** a failed operation is an exception, like a failed request ([ce69c7f](https://github.com/mogretici/nestlens/commit/ce69c7f9c5f4f5a20b08bd03ca736fe01ccad519))
* **model:** record Prisma on the Prisma people are running ([8e1e13f](https://github.com/mogretici/nestlens/commit/8e1e13f771c0423de1f745762454cebe7922464e))

# [0.11.0](https://github.com/mogretici/nestlens/compare/v0.10.1...v0.11.0) (2026-08-23)


### Bug Fixes

* **alerting:** throttle by what happened, and stop the key map growing ([8512948](https://github.com/mogretici/nestlens/commit/851294813a3f5a07cb34f65857bd31a8d24ea597))
* **api:** a JSON array body reached the storage as undefined ([8b8c62a](https://github.com/mogretici/nestlens/commit/8b8c62a40e6b13f95fdda3c1954052eca109407c))
* **api:** a refused caller is told when to come back, in the body too ([9654699](https://github.com/mogretici/nestlens/commit/9654699833eca12779730153d160676607ce9060))
* **api:** a refused caller was handed the deployment's stack trace ([b0d146c](https://github.com/mogretici/nestlens/commit/b0d146c06cf0123fb28f7eb12c578d83cc48a17d))
* **api:** bound how far an offset may reach into the list ([9f8f080](https://github.com/mogretici/nestlens/commit/9f8f080fb54038be85caac96b7748adb8d097a14))
* **api:** bound the tags one request may write ([f3fe351](https://github.com/mogretici/nestlens/commit/f3fe3516fea4ffe81aa37a0ee21649920d8cd3c7))
* **api:** give the same parameter the same answer ([4c0aa4a](https://github.com/mogretici/nestlens/commit/4c0aa4a0a4b8e31f34dd2db53f3ff88156626ba4))
* **api:** refuse a mount path that cannot be one ([d6be80f](https://github.com/mogretici/nestlens/commit/d6be80fdd8575d032d908d7677567d9cac5a2f56))
* **api:** refuse access on any answer that is not a grant ([2b6b48f](https://github.com/mogretici/nestlens/commit/2b6b48f333a5a1cdf2eafe070e46934240a9fd41))
* **api:** stop the guard's cleanup timer with the application ([76852e5](https://github.com/mogretici/nestlens/commit/76852e559dcb43d45b4bd1cf96a424381beaec59))
* **api:** tell a rate-limited client when to come back ([a55d3f5](https://github.com/mogretici/nestlens/commit/a55d3f575721f3aa4eec4979a3127e4e8048ddc8))
* **api:** validate the offset-paged endpoints, and let the storage narrow them ([e56f960](https://github.com/mogretici/nestlens/commit/e56f960dd17cd141597377c783d160660555fd63))
* **api:** validate the tag endpoint, which was the last one reading raw params ([19766c2](https://github.com/mogretici/nestlens/commit/19766c2f3dc606a103df8b6bfcfae3b0dff9da76))
* **ci:** a job without a Redis service must not wait for one ([9fff5d0](https://github.com/mogretici/nestlens/commit/9fff5d0cd469a1d4da209e2e7739da14a8956e10))
* **collector:** never reject into the application ([7147a02](https://github.com/mogretici/nestlens/commit/7147a02bd947d3af8137ed80ff71770645d1f55f))
* **collector:** put a deadline on the flush that shutdown waits for ([741df7e](https://github.com/mogretici/nestlens/commit/741df7e5c15e9975898c139709194a6fa365e737))
* **collector:** record when a thing happened, not when it was written ([e4e60d0](https://github.com/mogretici/nestlens/commit/e4e60d05d6f7fd0384616633143eb99ff443ba60))
* **collector:** the storage is handed one batch at a time ([17681f4](https://github.com/mogretici/nestlens/commit/17681f4b59a6f9455f805261d01ecb411a8a4ba3))
* **config:** keep a long duration from becoming a one-millisecond timer ([c234d14](https://github.com/mogretici/nestlens/commit/c234d14529434bc89a2573dc0234c41136d1c75c))
* **core:** a body containing __proto__ lost that half of itself ([c34c64e](https://github.com/mogretici/nestlens/commit/c34c64e1d383b989ecde670fa254f577840fedf5))
* **core:** bound the text family hashing reads ([b7ae55d](https://github.com/mogretici/nestlens/commit/b7ae55dc70b9a05eeadfe95a18fa8ae1c3dc614d))
* **dashboard:** "Entry not found" is a claim about the entry ([df50215](https://github.com/mogretici/nestlens/commit/df5021597f4fb22183565acae021f5563bcbc26e))
* **dashboard:** "Load N new entries" counted entries the list would not show ([34b14ec](https://github.com/mogretici/nestlens/commit/34b14ec961fb9276578ef363aca87a3b7f880589))
* **dashboard:** a dashboard that cannot bind must not stop the application ([1539e68](https://github.com/mogretici/nestlens/commit/1539e68d286817d249398d1ffce2aaa587b3c258))
* **dashboard:** a monitor that cannot see must not report an all-clear ([51cf1ee](https://github.com/mogretici/nestlens/commit/51cf1ee2002b40b922f89cccba7d6e70e7b3ad16))
* **dashboard:** a recorded query cannot take the tab down ([d9cf777](https://github.com/mogretici/nestlens/commit/d9cf7770415efe18b079c591b0b856b0d277790f))
* **dashboard:** an action that failed has to say so ([8423b10](https://github.com/mogretici/nestlens/commit/8423b100651f9afc6ed567a0f50d9a0237af891a))
* **dashboard:** an activity list that could not be fetched is not an empty one ([209e0e6](https://github.com/mogretici/nestlens/commit/209e0e6ba6ad04c6aa1a7cd7692d810cb0520839))
* **dashboard:** an entry the view cannot read still shows what it has ([630392f](https://github.com/mogretici/nestlens/commit/630392fdb9c827eb730a614102e3d38b5c8e9fa4))
* **dashboard:** clearing entries reported success without looking ([16912b4](https://github.com/mogretici/nestlens/commit/16912b4d4343e2d1a9c7494a24c18668d4162f62))
* **dashboard:** give the tag editor somewhere to be ([f8e940f](https://github.com/mogretici/nestlens/commit/f8e940fee23e6792d66268e3dd94ca2d2572bcbd))
* **dashboard:** keep an entry id on the list once ([47d27ab](https://github.com/mogretici/nestlens/commit/47d27ab0b5505cca2b2460c70c0cbc7a1eddbb13))
* **dashboard:** let the header reserve its own room ([1bc55fd](https://github.com/mogretici/nestlens/commit/1bc55fdfc766e46fb94ec2302bd8b94a20ad9769))
* **dashboard:** Prune Now told the reader nothing ([21a6f2d](https://github.com/mogretici/nestlens/commit/21a6f2dc5df2e19aac4e631f3e68567f820027cb))
* **dashboard:** show the entry the URL names, not the one that answered last ([842e702](https://github.com/mogretici/nestlens/commit/842e702d52319ce72c1c70e04f82e22477a05c92))
* **dashboard:** tell the browser which theme the page is using ([f2bbf06](https://github.com/mogretici/nestlens/commit/f2bbf0653ec652d2e8e7307b9e4f943b2a3410ae))
* **dashboard:** the dashboard does not tell gravatar.com who its users are ([b9a7505](https://github.com/mogretici/nestlens/commit/b9a75052e274209aee9e038860d8bf3d4dedc71b))
* **dashboard:** the range filters draw the focus ring they took away ([8a4e1db](https://github.com/mogretici/nestlens/commit/8a4e1db92885dba60fe6c15d88f8fe9f726ad4f1))
* **dashboard:** the request row on the timeline said [object Object] ([4cc21a9](https://github.com/mogretici/nestlens/commit/4cc21a999cd587d15f7bc57e179869b8afceb1cc))
* **dashboard:** the resolver waterfall was drawn a million times too large ([f9db840](https://github.com/mogretici/nestlens/commit/f9db840b37b917129f7c679f627cd364d87b7934))
* **dashboard:** the retention shown was the default, not the deployment's ([5a6b1a5](https://github.com/mogretici/nestlens/commit/5a6b1a5516ad808168a270fed0c035ae5440b6c1))
* **docs:** a JSDoc example block took the documentation build down again ([568dfab](https://github.com/mogretici/nestlens/commit/568dfabedd0cec28fc4d7bf2aa61c32651571286))
* **example:** the seed script has been reporting zeros ([8a0735a](https://github.com/mogretici/nestlens/commit/8a0735aefc24ea175e955bdd64503b3c415e5674))
* **exception:** installing NestLens changed the application's responses ([49fcdd3](https://github.com/mogretici/nestlens/commit/49fcdd3eced118a06fd695f56cc08aa70b9a1fac))
* export the watchers and the token a reader is told to import ([e8dd2d9](https://github.com/mogretici/nestlens/commit/e8dd2d9f42cd3a1c7fc33a84ba694eedb9b8275c))
* **graphql:** a failure while recording is not the operation's answer ([91a637b](https://github.com/mogretici/nestlens/commit/91a637b885b6041a749059f8d8bfceafa83fa8e3))
* **graphql:** a mutation behind a comment was recorded as a query ([69d884b](https://github.com/mogretici/nestlens/commit/69d884b69c3e9efc44f4ebf2b10d0eadd3c2cb53))
* **graphql:** a subscription is not lost because watching it failed ([af7efe6](https://github.com/mogretici/nestlens/commit/af7efe61bad6ed7c4531c980c745f56e6bbe1e85))
* **graphql:** a subscription whose client goes away is one that ended ([a6d8cd5](https://github.com/mogretici/nestlens/commit/a6d8cd59bc242858190266f6562fdbc79bfa557c))
* **graphql:** bound the variables an operation records ([a3bab53](https://github.com/mogretici/nestlens/commit/a3bab53bdd59a256040cb5c54cb3d25dd4e41063))
* **graphql:** bound what a rejected operation stores, and report the true count ([d053312](https://github.com/mogretici/nestlens/commit/d053312852764659fb9e6a4785769b0b824916f0))
* **graphql:** record an operation once when two plugins are registered ([8848105](https://github.com/mogretici/nestlens/commit/8848105b208539a0bd0f178e158fd3bf24166918))
* **graphql:** report the N+1, not the property reads beside it ([a653a87](https://github.com/mogretici/nestlens/commit/a653a875af67ad32875774524dc03cc60facbb0e))
* **graphql:** the Mercurius adapter guessed what Mercurius passes it ([701299d](https://github.com/mogretici/nestlens/commit/701299d6feca8f56b8502c697d68e8a4cb45c15f))
* **graphql:** the sanitizer keeps what the storage can write ([5edcd3f](https://github.com/mogretici/nestlens/commit/5edcd3f0d71085baeb1548085da5a2c738a11447))
* **graphql:** three kinds of operation vanished as "introspection" ([effb3f2](https://github.com/mogretici/nestlens/commit/effb3f2184fba1dd12c68296f19ee5711f83256c))
* **graphql:** three options did nothing on Mercurius ([94e9d15](https://github.com/mogretici/nestlens/commit/94e9d155f92ce1c4a91dc6446c064964e91c587a))
* **guard:** an answer counts whether or not it came in a native promise ([64336f9](https://github.com/mogretici/nestlens/commit/64336f9d764c30d3beb59ac2465f6704ab38ebaf))
* **guard:** the rate limiter remembered every caller it had ever seen ([09c179d](https://github.com/mogretici/nestlens/commit/09c179ddef97976b93f53585bd4e0ca13284f536))
* **http-client:** let a masking term mean what it means everywhere else ([8a21998](https://github.com/mogretici/nestlens/commit/8a219985fa9104b0c92e4165604912bcb8cdf33d))
* **job:** record BullMQ jobs that are removed when they finish ([85900db](https://github.com/mogretici/nestlens/commit/85900db8ef1f9092e02e0c525437190b67c4ee1c))
* **log:** a log call must not fail because NestLens is watching it ([cad73ef](https://github.com/mogretici/nestlens/commit/cad73ef05d9745329c1f4816f5c0feb8b4be4740))
* **masking:** a field holding a function is recorded, not carried ([5cfea60](https://github.com/mogretici/nestlens/commit/5cfea605077925bef8112471a5863100588baec1))
* **masking:** bound the walk by how much it visits, not only how deep it goes ([b875890](https://github.com/mogretici/nestlens/commit/b8758908a33f82d87bcee43f68f99c92023ef0b7))
* **masking:** record the payloads an ORM produces instead of dropping them ([5fb300f](https://github.com/mogretici/nestlens/commit/5fb300f1d6ef378cb35b82aa8543b52670babcf3))
* **masking:** the same key was masked in one field and printed in the next ([6cbab86](https://github.com/mogretici/nestlens/commit/6cbab861ccda39aff2922370e7c03d3d45245b0e))
* **model:** nine inserts in ten went unrecorded ([0d99ade](https://github.com/mogretici/nestlens/commit/0d99ade90a198286c48af1c8cfd79792ab69baad))
* **model:** recording an entity no longer breaks the query that produced it ([b925b8e](https://github.com/mogretici/nestlens/commit/b925b8e90390fcb738994680890405b00eefd505))
* **module:** say so when a second forRoot moves the dashboard ([d27f62d](https://github.com/mogretici/nestlens/commit/d27f62d4fbaec305a466efce72847476a358ff4a))
* **module:** switching NestLens off left its middleware on every route ([1ecf7d8](https://github.com/mogretici/nestlens/commit/1ecf7d82ff2beb149cfdf6dc827e7fd9237e2cb4))
* **pruning:** let one place decide what pruning does ([f5bf329](https://github.com/mogretici/nestlens/commit/f5bf329e07a6d7c22f1849dc5b1bbdf3f44aac77))
* **query:** a global ignore pattern hid every other query ([09a390b](https://github.com/mogretici/nestlens/commit/09a390b0160828e5f6b5d9a3dd76e1afcc9c6b9a))
* **query:** find the Prisma client a Nest application actually has ([599fae5](https://github.com/mogretici/nestlens/commit/599fae541c9fefab98bf6da84600999171049189))
* **redis:** an upgrade keeps the tag list it already had ([903661c](https://github.com/mogretici/nestlens/commit/903661c2593faa0cf1c2a0285985b9acd4f173eb))
* **redis:** choose the page from the rows that match, not the matches from the page ([1a40a5f](https://github.com/mogretici/nestlens/commit/1a40a5fc10ae143404af3bf071f15ef46ef459d1))
* **redis:** do not take the application down when Redis is not there ([73d500d](https://github.com/mogretici/nestlens/commit/73d500d591b360fae217c383223e0ceff543bfd2))
* **redis:** the three figures the dashboard opens on were zero ([546c9cb](https://github.com/mogretici/nestlens/commit/546c9cba6f1df7dafdf09c761860849deeae5bf5))
* **schedule:** give the registry and the jobs back ([dd264f1](https://github.com/mogretici/nestlens/commit/dd264f1c37841535ebb954bbb980030f38fe5430))
* **schedule:** two runs of one job at once no longer swap their outcomes ([93cbdeb](https://github.com/mogretici/nestlens/commit/93cbdebfe28312ccb4518a773b2881b9499af92e))
* **security:** mask credentials embedded in URLs and command lines ([5b29b8f](https://github.com/mogretici/nestlens/commit/5b29b8f034b7047b865dd76893bd1f81fcf7c190))
* **security:** mask the query string inside recorded URLs ([a0a7e6e](https://github.com/mogretici/nestlens/commit/a0a7e6e0e8baaa4ac77300d82779287671dd2416))
* **security:** remove the absolute paths partial sanitisation was leaving ([81cff9a](https://github.com/mogretici/nestlens/commit/81cff9aa2a5a9ce185ca2f6d996d98c1e0ce006e))
* **sqlite:** a filter means the same thing whatever alphabet the text is in ([6a82cac](https://github.com/mogretici/nestlens/commit/6a82cacba76c1dc15f2cdc4456f93cd630c54799))
* **sqlite:** store one timestamp format, and the one every reader expects ([30eb179](https://github.com/mogretici/nestlens/commit/30eb179c24f43b229b72fe59d1d8ef5d33a5372c))
* **storage:** accept an offset with no limit on SQLite ([c27e9b8](https://github.com/mogretici/nestlens/commit/c27e9b8fa37c004427828cfb13ece8f972060526))
* **storage:** asking for operations without N+1 returned none of them ([ac8c5b6](https://github.com/mogretici/nestlens/commit/ac8c5b602160dc167129432eff7c7454fb3ca068))
* **storage:** do not stop the application when the database will not open ([af0aa7a](https://github.com/mogretici/nestlens/commit/af0aa7a6c95bbc587b609589fceafd883d40b4d4))
* **storage:** keep a small entry ceiling near what was asked for ([c210de6](https://github.com/mogretici/nestlens/commit/c210de61a12bf98f793906149e4e673ac709c85a))
* **storage:** make tags mean the same thing on every backend ([00a7e8a](https://github.com/mogretici/nestlens/commit/00a7e8a44ea2224da3dcd660ebaef453fb038a12))
* **storage:** one payload that cannot be written must not stop the rest ([42a08b6](https://github.com/mogretici/nestlens/commit/42a08b60eb143d28893d17327899a0c0a1093cc6))
* **storage:** search for the text the reader typed, not a pattern ([8ce0574](https://github.com/mogretici/nestlens/commit/8ce05747679c05d5701ba192aceaa3c59aae7f20))
* **storage:** treat a path filter as text, not as a regular expression ([6fe4fa4](https://github.com/mogretici/nestlens/commit/6fe4fa4470bec6e06fbf69ed04ebbbc888375a5a))
* **tags:** a tag NestLens writes is now as bounded as one a reader writes ([8e6b481](https://github.com/mogretici/nestlens/commit/8e6b4814384c8d5bb21dade97e55b2a2547ba4dc))
* **tags:** one entry carries no more tags than the API would accept ([b662ad3](https://github.com/mogretici/nestlens/commit/b662ad3930bd5fb49cf20b2ac174edcc57888877))
* **types:** export every configuration type from the package root ([dd787bb](https://github.com/mogretici/nestlens/commit/dd787bb2a616efc01743b812df199dadfdac9890))
* **watchers:** give back what the last five borrowed ([538cbe6](https://github.com/mogretici/nestlens/commit/538cbe6c320fee08f68a0a5d831be5ab86af4c35))
* **watchers:** make a wrapped method indistinguishable from the one it replaced ([2c18de3](https://github.com/mogretici/nestlens/commit/2c18de3b0450acdc26a8358beefb4bdc05b777f9))
* **watchers:** recognise NestLens's own traffic by path segment ([c5e3ddf](https://github.com/mogretici/nestlens/commit/c5e3ddf4d8d7ae18b7b0f3dff3ffc59a09703938))
* **watchers:** record the address the guard authorizes with ([66b9b49](https://github.com/mogretici/nestlens/commit/66b9b495e87b0320c130b8b68c926de149851f9c))
* **watchers:** stop discarding the payloads that are worth reading ([6a6235e](https://github.com/mogretici/nestlens/commit/6a6235e320914d6dba0421f1f57aebd93038637f))
* **watchers:** survive a value that is not an Error ([c98b24b](https://github.com/mogretici/nestlens/commit/c98b24b9bb328dea0e5acdafc1e3c517167fea4a))
* **watchers:** three more wrappers that changed what the caller got back ([931caa1](https://github.com/mogretici/nestlens/commit/931caa144f9a593ca63e32b5138c7e5938c35a8d))
* **watchers:** two watchers put back something the host never wrote ([884fd4f](https://github.com/mogretici/nestlens/commit/884fd4ff8a9971ef8d1b98458120b3e596dd43c0))
* **watchers:** wrapping replaced the caller's return value with a Promise ([4b134d5](https://github.com/mogretici/nestlens/commit/4b134d5163e1245c394b858820554a4b96f3b884))


### Features

* **api:** narrow a list by when it happened and how long it took ([ce2987a](https://github.com/mogretici/nestlens/commit/ce2987a11fec7bdbc1d47524dccbfe82a12d575f))
* **collector:** report whether NestLens is keeping up ([dc08ff3](https://github.com/mogretici/nestlens/commit/dc08ff35e5bf6cc946388eedcd5189d17ea66481))
* **dashboard:** filter a list by time window and by duration ([12f6f6d](https://github.com/mogretici/nestlens/commit/12f6f6d56e874e4e6bc4cc644d0911a04767ae18))
* **dashboard:** show when each thing inside a request happened ([31aed3c](https://github.com/mogretici/nestlens/commit/31aed3c226036661f2d8562651fa4e8b4e159d69))
* **graphql:** record subscriptions, which nothing was doing ([e9e8a86](https://github.com/mogretici/nestlens/commit/e9e8a862b1063c1c570e35b91dce61278c6bd668))
* remove the code nothing reaches ([0028d6e](https://github.com/mogretici/nestlens/commit/0028d6e8b5631d01248f90990876956170a6c5c6))
* **schedule:** record @Interval and @Timeout, and a failure as a failure ([a0ee721](https://github.com/mogretici/nestlens/commit/a0ee721133c721559641e445b00b90a1e6203aa0))
* **storage:** bound every store by size, not only by age ([3a53405](https://github.com/mogretici/nestlens/commit/3a53405399d5448780c31b198987c7c36f3c9a77))
* **tags:** a monitored tag keeps its entries through pruning ([de407e3](https://github.com/mogretici/nestlens/commit/de407e3df973921d0934254becd79c74411f627c))


### Performance Improvements

* **dashboard:** bound the live feed instead of growing it forever ([4fc5661](https://github.com/mogretici/nestlens/commit/4fc5661e62c9edc7e54ff67df24f6fc31916d9c9))
* **dashboard:** the live feed asked for a bigger page every five seconds ([076938f](https://github.com/mogretici/nestlens/commit/076938fa7ef71ee84d4143a31f127c4479a16676))
* **filters:** compile a path pattern once, not once per entry ([c263878](https://github.com/mogretici/nestlens/commit/c2638785fab2c683946bde14161987651cbdc917))
* **graphql:** stop hashing a query nobody will read in full ([97f76da](https://github.com/mogretici/nestlens/commit/97f76da5a29a7cb497c1b772949d919e6e5df086))
* **graphql:** stop keeping subscription messages nothing reads ([a2e4b0f](https://github.com/mogretici/nestlens/commit/a2e4b0f531772180543e78a769412a28e55126ef))
* **redis:** spend a round trip per page, not per row ([ed587ab](https://github.com/mogretici/nestlens/commit/ed587ab3d23bab2f0ecc131bf5e401c72209ebd3))
* **redis:** stop reading tags for entries a filter is about to discard ([a0f0de9](https://github.com/mogretici/nestlens/commit/a0f0de98cb0ec4ae4b1eec2b53fc84021ba5ad29))

## [0.10.1](https://github.com/mogretici/nestlens/compare/v0.10.0...v0.10.1) (2026-08-21)


### Bug Fixes

* **authorization:** honour an explicit null in allowedEnvironments ([8e64381](https://github.com/mogretici/nestlens/commit/8e643812caa7936902a10767fe0d5205e259dfaa))

# [0.10.0](https://github.com/mogretici/nestlens/compare/v0.9.7...v0.10.0) (2026-08-21)


### Bug Fixes

* **dashboard:** hide the memory row when nothing measured it ([720c784](https://github.com/mogretici/nestlens/commit/720c7844367cdb285ffbcf3a9fce9aa3a5aafed2))
* **graphql:** mask the fields a term names, not every field containing it ([ba4457b](https://github.com/mogretici/nestlens/commit/ba4457b04026f94d015c8ae9a4c040939f844170))
* **graphql:** mask what the collector would, in payloads it no longer walks ([11beb52](https://github.com/mogretici/nestlens/commit/11beb527663f33138ebd12bc8434759963c07d21))
* **module:** keep the application starting with the log watcher off ([dd71eb0](https://github.com/mogretici/nestlens/commit/dd71eb04c09ffc2e26338e133915a899934a3d8d))
* **watchers:** stop a configured watcher switching itself off ([6d6783c](https://github.com/mogretici/nestlens/commit/6d6783cc401d2a798fba014bc24901569b898de2))


### Features

* **dashboard:** serve the dashboard on a listener of its own ([04dcd5f](https://github.com/mogretici/nestlens/commit/04dcd5f9f44286065741921deccf1f00e0278596))
* **sampling:** record a fraction of traffic, a whole request at a time ([4889e66](https://github.com/mogretici/nestlens/commit/4889e66a21bf8e035df820a0c481f63d3ec44177))


### Performance Improvements

* **graphql:** reject an oversized response without serializing it ([ccd9e12](https://github.com/mogretici/nestlens/commit/ccd9e129ef94d1ad0873701dc04838fe702707c6))
* **request:** stop measuring heap growth nobody can use ([10829e3](https://github.com/mogretici/nestlens/commit/10829e368104203f7ee8ccd7ec8b253e26346b5d))
* **storage:** evict the oldest entry without walking the map ([a13d591](https://github.com/mogretici/nestlens/commit/a13d59105c3bad7a12c8c2c8d4c54055a011e18c))

## [0.9.7](https://github.com/mogretici/nestlens/compare/v0.9.6...v0.9.7) (2026-08-15)


### Bug Fixes

* **dashboard:** stop cursor refetch loop on Queries and Exceptions pages ([ed8066a](https://github.com/mogretici/nestlens/commit/ed8066afba22b22ed1ea2b520bb96b719203e63e))

## [0.9.6](https://github.com/mogretici/nestlens/compare/v0.9.5...v0.9.6) (2026-08-13)


### Bug Fixes

* **ci:** stop the auto-merge job waiting for itself ([df66e0d](https://github.com/mogretici/nestlens/commit/df66e0d20eb2806bac9dae5fc5a237d3fb221e10))

## [0.9.5](https://github.com/mogretici/nestlens/compare/v0.9.4...v0.9.5) (2026-08-13)


### Bug Fixes

* **example:** update the demo application's dependencies ([d3ad336](https://github.com/mogretici/nestlens/commit/d3ad336cafa9e82ceb225e8897e465759a23a5b6))

## [0.9.4](https://github.com/mogretici/nestlens/compare/v0.9.3...v0.9.4) (2026-08-13)


### Bug Fixes

* **api:** read the filters by name, not by whatever the request produced ([3c6dadb](https://github.com/mogretici/nestlens/commit/3c6dadb576b8a477a1f734b18e635ead3441c13f))

## [0.9.3](https://github.com/mogretici/nestlens/compare/v0.9.2...v0.9.3) (2026-08-13)


### Bug Fixes

* **security:** close what code scanning found in the shipped code ([9babf3b](https://github.com/mogretici/nestlens/commit/9babf3b48aefed7abc8a0f0757a0a2ad555a9d85))


### Reverts

* **example:** keep the lockfile CI can install ([1bc4a14](https://github.com/mogretici/nestlens/commit/1bc4a14038c05752651bf4195e5a8677c46f84bb))

## [0.9.2](https://github.com/mogretici/nestlens/compare/v0.9.1...v0.9.2) (2026-08-13)


### Bug Fixes

* **ci:** let the release reach main again ([37cf306](https://github.com/mogretici/nestlens/commit/37cf306d22f171bb7be16aa8b3c6e8e29b651932))
* **dashboard:** keep the application alive when a page throws ([ccd2aef](https://github.com/mogretici/nestlens/commit/ccd2aefab722338dc82f349ecad2b0766f4cc74d))

## [0.9.1](https://github.com/mogretici/nestlens/compare/v0.9.0...v0.9.1) (2026-08-13)


### Bug Fixes

* **docs:** build the documentation site in CI, where it can fail usefully ([9d416dc](https://github.com/mogretici/nestlens/commit/9d416dce047d620a068a4d9f2a398e385c2a5d74))

# [0.9.0](https://github.com/mogretici/nestlens/compare/v0.8.13...v0.9.0) (2026-08-13)


### Bug Fixes

* **ci:** pin the test-time sqlite driver to a version typeorm accepts ([68ea09b](https://github.com/mogretici/nestlens/commit/68ea09b733a98b21f085a62c7797360954377799))
* **ci:** stop Node 24 aborting in better-sqlite3's teardown ([b107377](https://github.com/mogretici/nestlens/commit/b10737725d3ccba3fabda788196d3828885baa92))
* **ci:** test the Node versions people actually run ([9bfaac7](https://github.com/mogretici/nestlens/commit/9bfaac78a9540cc077c2278b938b28fea8f7845d))
* **dashboard:** resolve the theme during render, not after it ([d116385](https://github.com/mogretici/nestlens/commit/d116385acd024b7e41f0f92b44e13867f2fa50da))
* **security:** close what CodeQL found on its first run ([205197a](https://github.com/mogretici/nestlens/commit/205197a01a545b9b865ee9723ca019bb9ab3738d)), closes [hi#severity](https://github.com/hi/issues/severity)
* **security:** serve from the listing, not from a path the caller wrote ([43b2385](https://github.com/mogretici/nestlens/commit/43b2385698c116329950888b1c8175813ab0020c))
* stop NestLens holding the process open ([8d5605d](https://github.com/mogretici/nestlens/commit/8d5605dbb45bfe3d84da166434ce95c5f261efa1))
* **storage:** hold every backend to one behaviour contract ([c6baae4](https://github.com/mogretici/nestlens/commit/c6baae42519c3aea637f1fac886c5eadcd83ad20))


### Features

* **dashboard:** compress the bundle on the way out ([dd2a322](https://github.com/mogretici/nestlens/commit/dd2a32253596ac7b76be7965785698c93119ac71))
* **package:** declare what the package publishes ([3dab3fa](https://github.com/mogretici/nestlens/commit/3dab3fa9098c282476469246006eff5ef710d290))
* **sqlite:** version the schema on disk ([e557f86](https://github.com/mogretici/nestlens/commit/e557f863371e74488107ec7c295cf257f5651fef))
* **storage:** say when in-memory entries cannot be shared ([5b6489b](https://github.com/mogretici/nestlens/commit/5b6489bf6f9771d0e2d788516173a5784cb39e00))


### Performance Improvements

* **dashboard:** one chunk per detail view, and real numbers for the rest ([58fbc09](https://github.com/mogretici/nestlens/commit/58fbc091c0122927ab23982f035a78c503636bdc))

## [0.8.13](https://github.com/mogretici/nestlens/compare/v0.8.12...v0.8.13) (2026-08-12)


### Bug Fixes

* **api:** enforce the input limits that were only ever documented ([b7b3f89](https://github.com/mogretici/nestlens/commit/b7b3f8918892d50e5b81f8c98e6ae47fd73a890a))
* **docs:** fail the build on a broken link instead of warning ([3d3a97b](https://github.com/mogretici/nestlens/commit/3d3a97b217843caa0beb452729612c1abcf64ef6))
* **security:** mask entry payloads, as the architecture always described ([fc60e7c](https://github.com/mogretici/nestlens/commit/fc60e7c4656cf80dc3446121c4fe80c0333628dd))

## [0.8.12](https://github.com/mogretici/nestlens/compare/v0.8.11...v0.8.12) (2026-08-12)


### Bug Fixes

* **api:** answer a POST without a body properly ([e630ea1](https://github.com/mogretici/nestlens/commit/e630ea184b259e029064ca2ee54a4e02fed36f86))

## [0.8.11](https://github.com/mogretici/nestlens/compare/v0.8.10...v0.8.11) (2026-08-12)


### Bug Fixes

* **watchers:** give back the methods they replaced ([3639108](https://github.com/mogretici/nestlens/commit/3639108daf85cd48ffea56540800c0300d758a3f))

## [0.8.10](https://github.com/mogretici/nestlens/compare/v0.8.9...v0.8.10) (2026-08-12)


### Bug Fixes

* attribute entries to the request that caused them ([b6e1d40](https://github.com/mogretici/nestlens/commit/b6e1d40e09e9dbb9cbd470c09d0c834adb066ed2))

## [0.8.9](https://github.com/mogretici/nestlens/compare/v0.8.8...v0.8.9) (2026-08-12)


### Bug Fixes

* **storage:** apply dashboard filters on Redis, and share one implementation ([4ec1f4e](https://github.com/mogretici/nestlens/commit/4ec1f4e7a357e407c7a1543034d9601c88710c97))

## [0.8.8](https://github.com/mogretici/nestlens/compare/v0.8.7...v0.8.8) (2026-08-12)


### Bug Fixes

* **core:** stop amplifying a storage outage inside the host application ([eebb021](https://github.com/mogretici/nestlens/commit/eebb02160ec30fbf4c58fe9d6ba80b831d5df3cb))
* **security:** mask fields whose names contain a sensitive term ([f5f66fe](https://github.com/mogretici/nestlens/commit/f5f66fe6193e9d9e457007e53dba482eee0b79e8))

## [0.8.7](https://github.com/mogretici/nestlens/compare/v0.8.6...v0.8.7) (2026-08-11)


### Bug Fixes

* **security:** stop reading X-Forwarded-For when no proxy is trusted ([fa76233](https://github.com/mogretici/nestlens/commit/fa7623368fedb9319d954ad3c853c96be1489249))

## [0.8.6](https://github.com/mogretici/nestlens/compare/v0.8.5...v0.8.6) (2026-08-11)


### Bug Fixes

* **storage:** keep booting when Redis cannot answer the rescore ([b439535](https://github.com/mogretici/nestlens/commit/b439535bec89da393f1af1091507c4a6e91f6ce9))
* **storage:** page Redis by sequence, not by save time ([c1ee1d3](https://github.com/mogretici/nestlens/commit/c1ee1d310f989581b0ce4899d0873f9ad6310d9a))

## [0.8.5](https://github.com/mogretici/nestlens/compare/v0.8.4...v0.8.5) (2026-08-11)


### Bug Fixes

* **dashboard:** match the SPA catch-all to the router in use ([a060d39](https://github.com/mogretici/nestlens/commit/a060d39ea3bf9670e6d8afd348f13032d3e04df2))

## [0.8.4](https://github.com/mogretici/nestlens/compare/v0.8.3...v0.8.4) (2026-08-11)


### Bug Fixes

* **package:** declare the express types and stop shipping unusable maps ([bc69c15](https://github.com/mogretici/nestlens/commit/bc69c15d02746e24edce1438326d90012f45aa7d))

## [0.8.3](https://github.com/mogretici/nestlens/compare/v0.8.2...v0.8.3) (2026-08-11)


### Bug Fixes

* **dashboard:** call useMemo before the early return in RelatedEntries ([08d2f1e](https://github.com/mogretici/nestlens/commit/08d2f1eaa10df45892a7edf636ae008c2aa6020e))
* **deps:** update dependencies with published advisories ([280998a](https://github.com/mogretici/nestlens/commit/280998a3d523be90319c87ba646db33fba3532c2))

## [0.8.2](https://github.com/mogretici/nestlens/compare/v0.8.1...v0.8.2) (2026-08-11)


### Bug Fixes

* **core:** reject a non-positive pruning interval or age ([190c10d](https://github.com/mogretici/nestlens/commit/190c10d3d028e2ee89984a218cb38beacf88dcf9))
* **storage:** read limit 0 the same way on every backend ([03764c4](https://github.com/mogretici/nestlens/commit/03764c4cfd5b622ed559cd1d96c6a4de5141c321))
* **storage:** report why Redis storage failed to start ([bc6d473](https://github.com/mogretici/nestlens/commit/bc6d473fde6ba988d23508d0e2da1f67dd4297fc))
* **watchers:** honour a capture size limit of zero ([93b891f](https://github.com/mogretici/nestlens/commit/93b891f4d9c213625a3c919bccb99b1a69a9d19c))

## [0.8.1](https://github.com/mogretici/nestlens/compare/v0.8.0...v0.8.1) (2026-08-11)


### Bug Fixes

* make the dev server reach the API, and the e2e suite mean something ([ac832ec](https://github.com/mogretici/nestlens/commit/ac832ec35024c555c0d4bed2afc5d936696ad3fb))

# [0.8.0](https://github.com/mogretici/nestlens/compare/v0.7.0...v0.8.0) (2026-08-10)


### Bug Fixes

* order entries deterministically when timestamps collide ([0ce9372](https://github.com/mogretici/nestlens/commit/0ce937227d4068c30437842dab5d11ecbddd8d45))
* track scheduled jobs on NestJS 9 and 10 ([02f485e](https://github.com/mogretici/nestlens/commit/02f485ee942958c43b112eac56d6a6e60f167350))


### Features

* remove deprecated configuration fields ([378aeed](https://github.com/mogretici/nestlens/commit/378aeedd1ef3693e8bc2fe98f3a3ad800110740a))
* serve NestLens's own responses outside the host's pipeline ([2207446](https://github.com/mogretici/nestlens/commit/2207446332298e4f0c821bdc8e508546349d9f1b))


### Performance Improvements

* let browsers cache the dashboard bundle ([f8f5565](https://github.com/mogretici/nestlens/commit/f8f556500965830057d42709ab4203b8bd3f6ed5))

# [0.7.0](https://github.com/mogretici/nestlens/compare/v0.6.2...v0.7.0) (2026-08-10)


### Features

* **dashboard:** real-time live-tail over SSE ([f53190e](https://github.com/mogretici/nestlens/commit/f53190eed6a96b7a0bb33daf1e5404bf348ad269))
* real-time entry stream powering SSE live-tail and webhook alerting ([eeda758](https://github.com/mogretici/nestlens/commit/eeda758049c19fcdeefdbe9f7f8b8bcc25bca983))

## [0.6.2](https://github.com/mogretici/nestlens/compare/v0.6.1...v0.6.2) (2026-08-10)


### Bug Fixes

* stop recording NestLens's own traffic behind a global prefix ([dfb8839](https://github.com/mogretici/nestlens/commit/dfb8839390524f9f339917b6170f0a6beb150e79))

## [0.6.1](https://github.com/mogretici/nestlens/compare/v0.6.0...v0.6.1) (2026-08-07)


### Bug Fixes

* keep the dashboard reachable under a global prefix ([bb62e4f](https://github.com/mogretici/nestlens/commit/bb62e4f09e302520e6b2928d7116c62928b6ee23)), closes [#10](https://github.com/mogretici/nestlens/issues/10)

# [0.6.0](https://github.com/mogretici/nestlens/compare/v0.5.2...v0.6.0) (2026-08-06)


### Features

* honour the configured path when mounting the dashboard and API ([2c58bae](https://github.com/mogretici/nestlens/commit/2c58baed91489475d0a7b8fe01ccb03271efbaff)), closes [#10](https://github.com/mogretici/nestlens/issues/10)


### ⚠️ Behaviour change — the REST API moved

`NestLensConfig.path` was documented as the base URL for the dashboard **and** its API, but nothing read it when mounting routes. It now works, which means the API sits under the configured prefix instead of the server root:

| | before | after (default `path`) |
|---|---|---|
| Dashboard | `/nestlens` | `/nestlens` — unchanged |
| REST API | `/__nestlens__/api/*` | `/nestlens/__nestlens__/api/*` |
| SSE stream | `/__nestlens__/stream` | `/nestlens/__nestlens__/stream` |

Nothing to do if you only use the dashboard. Update your URLs if you call the internal API directly:

```diff
- curl -X POST http://localhost:3000/__nestlens__/api/prune
+ curl -X POST http://localhost:3000/nestlens/__nestlens__/api/prune
```

Shipped as a minor rather than a major because the package is still pre-1.0, where [SemVer §4](https://semver.org/#spec-item-4) allows breaking changes without a major bump.

## [0.5.2](https://github.com/mogretici/nestlens/compare/v0.5.1...v0.5.2) (2026-08-06)


### Bug Fixes

* **dashboard:** make duration and number formatting deterministic ([c37ad7c](https://github.com/mogretici/nestlens/commit/c37ad7c3cf9f910670ff1d5410759e28c5006814))

## [0.5.1](https://github.com/mogretici/nestlens/compare/v0.5.0...v0.5.1) (2026-08-06)


### Bug Fixes

* stop importing @nestjs/swagger as an undeclared dependency ([213a766](https://github.com/mogretici/nestlens/commit/213a766950717056f886a968a5783595a8c6fd64))

# [0.5.0](https://github.com/mogretici/nestlens/compare/v0.4.2...v0.5.0) (2026-08-04)


### Features

* GraphQL headers & tags, entry search, and duplicate-package-safe API validation ([a735cf8](https://github.com/mogretici/nestlens/commit/a735cf8de75d3c35f9a57519493e767bbbbceb08))
* **graphql:** make masked request headers configurable ([60d1420](https://github.com/mogretici/nestlens/commit/60d1420a1cd7f1af5d3a685c7060ee702fb612be))

## [0.4.2](https://github.com/mogretici/nestlens/compare/v0.4.1...v0.4.2) (2026-06-30)


### Bug Fixes

* **http:** support the Fastify adapter, not just Express ([f303bce](https://github.com/mogretici/nestlens/commit/f303bcec66a08bed7e8aa61b406c228e23419948)), closes [#8](https://github.com/mogretici/nestlens/issues/8)
* **schedule:** auto-detect SchedulerRegistry via DiscoveryService ([3de8fe2](https://github.com/mogretici/nestlens/commit/3de8fe274747dac1e23b0bc37cc3edb8fdad4094)), closes [#7](https://github.com/mogretici/nestlens/issues/7)

## [0.4.1](https://github.com/mogretici/nestlens/compare/v0.4.0...v0.4.1) (2026-04-15)


### Bug Fixes

* **query:** wire TypeORM watcher through EntitySubscriber + Logger ([#6](https://github.com/mogretici/nestlens/issues/6)) ([36cc78d](https://github.com/mogretici/nestlens/commit/36cc78d69e894600725c1173e19027e2e55774c2)), closes [#5](https://github.com/mogretici/nestlens/issues/5)

# [0.4.0](https://github.com/mogretici/nestlens/compare/v0.3.5...v0.4.0) (2026-01-27)


### Features

* add BullMQ integration with setup methods and event handling ([42d155b](https://github.com/mogretici/nestlens/commit/42d155b221e2dd6bdda808c7561585f1ee616c98))
* add BullMQ integration with setup methods and event handling ([#4](https://github.com/mogretici/nestlens/issues/4)) ([67dc547](https://github.com/mogretici/nestlens/commit/67dc54787c6b05718a3451e728c434196825a04f))

## [0.3.5](https://github.com/mogretici/nestlens/compare/v0.3.4...v0.3.5) (2026-01-08)


### Bug Fixes

* update dashboard views and payload types for enhanced data handling ([6d1225e](https://github.com/mogretici/nestlens/commit/6d1225e30d27c9a35a7cc388d688d1924c634e2a))

## [0.3.4](https://github.com/mogretici/nestlens/compare/v0.3.3...v0.3.4) (2026-01-08)


### Bug Fixes

* add `tsc-alias` to build pipeline and update dependencies ([5f84677](https://github.com/mogretici/nestlens/commit/5f84677646f4e9a83660a74014f53a4db679d5b7))

## [0.3.3](https://github.com/mogretici/nestlens/compare/v0.3.2...v0.3.3) (2026-01-08)


### Bug Fixes

* enhance validation, exception handling, and package resolution ([0736a34](https://github.com/mogretici/nestlens/commit/0736a34a7f492ae844011d20f3f386193c26c563))

## [0.3.2](https://github.com/mogretici/nestlens/compare/v0.3.1...v0.3.2) (2026-01-08)


### Bug Fixes

* implement Mercurius auto-registration for GraphQL watcher ([6ef5092](https://github.com/mogretici/nestlens/commit/6ef50926109ae9edc1095db7d4aa0d914aa881ea))
* specify root option in sendFile to support pnpm package structure ([#2](https://github.com/mogretici/nestlens/issues/2)) ([ce92fdd](https://github.com/mogretici/nestlens/commit/ce92fddcf050930c2bf087a0a2bb8693ddde4a93))

# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

### [0.3.1](https://github.com/mogretici/nestlens/compare/v0.3.0...v0.3.1) (2026-01-03)


### Bug Fixes

* run sync-versions before commit via postbump hook ([811527d](https://github.com/mogretici/nestlens/commit/811527d104ce22ce936b95d4edd18ad7cab6b9a3))

## [0.3.0](https://github.com/mogretici/nestlens/compare/v0.2.0...v0.3.0) (2025-12-27)


### Features

* add GraphQL watcher, dashboard improvements, docs screenshots ([b414f25](https://github.com/mogretici/nestlens/commit/b414f25ff3b31836408eec8e23db8bed79cb1d2b))


### Bug Fixes

* handle non-HTTP contexts and improve exception handling ([f58ef0e](https://github.com/mogretici/nestlens/commit/f58ef0e0cfe79e549585720ff4c90bdf02232c3a))

## [0.2.1] - 2024-12-24

### Bug Fixes
- Handle non-HTTP contexts properly in request watcher
- Improve exception handling for edge cases

## [0.2.0] - 2024-12-23

### Features
- Add support for multiple storage drivers
  - **Memory Storage**: In-memory storage for development
  - **SQLite Storage**: Persistent storage with automatic pruning
  - **Redis Storage**: Distributed storage for production
- Comprehensive test suite for all storage drivers

## [0.1.2] - 2024-12-21

### Bug Fixes
- Include README and LICENSE files in npm package

## [0.1.1] - 2024-12-20

### Documentation
- Update README with badge links and improved installation instructions

## [0.1.0] - 2024-12-20

### Added
- Initial release
- 18 watchers for comprehensive monitoring:
  - Request Watcher - HTTP request tracking
  - Query Watcher - Database query monitoring (TypeORM, Prisma, Raw SQL)
  - Exception Watcher - Error tracking with stack traces
  - Log Watcher - Centralized log aggregation
  - Job Watcher - Bull/BullMQ queue monitoring
  - Cache Watcher - Cache operations tracking
  - Redis Watcher - Redis command monitoring
  - HTTP Client Watcher - Outgoing HTTP requests (Axios)
  - Mail Watcher - Email tracking
  - Event Watcher - Event emission monitoring
  - Schedule Watcher - Cron job tracking
  - Command Watcher - CLI command monitoring
  - Notification Watcher - Notification tracking
  - Gate Watcher - Authorization checks
  - View Watcher - Template rendering
  - Model Watcher - ORM model events
  - Dump Watcher - Debug dumps
  - Batch Watcher - Batch operations
- Beautiful React dashboard with dark mode
- Real-time auto-refresh
- Powerful filtering system
- Family tracking for related entries
- Automatic slow query detection
- Sensitive data masking
- SQLite storage with automatic pruning
- IP whitelist and custom authorization
- Cursor-based pagination for large datasets
- Comprehensive test suite (2300+ tests)

### Security
- Pagination limits to prevent DoS (max 1000 records)
- Input validation on all API endpoints
- Sensitive header and body masking
- Configurable access control
