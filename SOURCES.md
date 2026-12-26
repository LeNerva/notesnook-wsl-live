# Implementation evidence

Notesnook [v3.4.15](https://github.com/streetwriters/notesnook/releases/tag/v3.4.15) at bc77ef420aa6622deb16564de8446be33851ce9f. These are internal source contracts, without a guarantee of third-party support.

| Decision | Pinned evidence |
|---|---|
| Core 8.1.3 and SignalR 8.0.7 | [Manifest][core], [lock][lock], [public exports][exports]. Runtime entry packages/core/dist/cjs/index.js. |
| Login sequence, MFA, device creation | [Official UI][ui], [email and password sign-in][auth], [MFA delivery][mfa], [device registration][devices]. The helper requests ordinary Core login. |
| Memory-backed state | [KV accessor][kv], [Core setup][db], [token refresh and logout][token]. Only the private process's KV methods are substituted. The app profile is never opened. |
| Encryption | [Official web storage][storage], [Node reference][node], [Core data keys][keys], [crypto 2.1.3][crypto], [sodium 2.1.3][sodium]. Crypto entry packages/crypto/dist/index.js, with the Node sodium-native binding. Other local packages are logger 2.1.3 and intl 1.0.0. |
| Fixed fetch-only transport | [Core fetch and send branches][fetch], [SignalR creation and handlers][hub], [per-item key versions][chunks]. Older fetch methods are not retried. |
| Why a separate in-memory reader | [Core fetch completion][stop] can call [Inbox processing][inbox], including local note creation. [Content getter][getter] may persist preprocessing. The helper instead uses the official [text converter][txt] and the [note][note] and [content][content] shapes. |
| Account effects | [Public sync server fetch][server] and [envelope serializer][raw] at e90f4ed6d770008473ddae2e180c2f8f5c7f990a. Fetch can register missing devices, update access times and clear pending delivery state. Deployed service revision is unknown. |

Review upstream GPL-3.0-or-later requirements before distributing Core or a combined product. This archive contains no upstream dependencies.

[core]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/package.json
[lock]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/package-lock.json#L665-L680
[exports]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/index.ts#L20-L46
[ui]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/apps/web/src/stores/user-store.ts#L113-L140
[auth]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/user-manager.ts#L147-L249
[mfa]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/mfa-manager.ts
[devices]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/devices.ts#L32-L51
[kv]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/index.ts#L184-L188
[db]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/index.ts#L342-L344
[token]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/token-manager.ts#L64-L160
[storage]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/apps/web/src/interfaces/storage.ts#L109-L215
[node]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/__mocks__/node-storage.mock.ts#L83-L121
[keys]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/user-manager.ts#L581-L656
[crypto]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/crypto/package.json
[sodium]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/sodium/package.json
[fetch]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/index.ts#L174-L272
[hub]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/index.ts#L504-L627
[chunks]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/index.ts#L374-L433
[stop]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/index.ts#L309-L339
[inbox]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/merger.ts#L308-L345
[getter]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/collections/content.ts#L219-L225
[txt]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/content-types/tiptap.ts#L78-L92
[note]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/types.ts#L182-L223
[content]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/types.ts#L397-L422
[server]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L231-L332
[raw]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Models/RawSyncItem.cs#L179-L188
