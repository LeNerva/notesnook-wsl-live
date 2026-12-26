# Inbox delivery and account effects

**A positive acknowledgement can affect redelivery to this device.** The previous reader acknowledged and discarded the Inbox payload. That was too broad. The revised [fetch handler](client.mts) returns false on nonempty or malformed SendInboxItems and rejects the refresh even if a server subsequently reports success. It never imports or decrypts those items. No Inbox, note edit, create, delete, upload or sync-control tools are exposed.

## What the public source establishes

The [public server implementation][v4] is pinned to e90f4ed6d770008473ddae2e180c2f8f5c7f990a. Its deployed revision and any other server cleanup paths are unknown.

1. V4 includes monographs and Inbox. Earlier methods that omit Inbox also omit V4-only collections. Downgrading can compromise coverage. See [fetch flags][v4] and [collection selection][defs].
2. [Ordinary SendItems batches][chunks] are acknowledged individually. For incremental sync the server can remove those pending IDs for this user and device immediately. The helper accepts ordinary notes and content and skips known unrelated collections including Inbox history. History is different from a pending Inbox delivery. Unknown collection types fail closed.
3. [SendInboxItems][delivery] is separate. For a reset device the server considers all Inbox items for the account. Otherwise it looks up pending inbox_item IDs. A false acknowledgement throws before the final device ResetAsync. A true acknowledgement allows the fetch to complete and, if the generation is current, reset the device's pending sync state. That can affect future delivery for the helper. The [official client][pending] stages Inbox items before returning true, then [processes them][cleanup] into [local records][merge]. This reader has no import path.
4. [The explicit account-wide Inbox deletion shown in this hub][push] occurs on a **note push** with matching IDs. An Inbox acknowledgement does not itself call that deletion branch. This helper never invokes PushItems. I found no evidence here that its fetch acknowledgement alone deletes an Inbox item globally or acknowledges on behalf of another device. Nor can I guarantee all other clients' delivery. The body of [SyncDeviceService][deviceService] was not locally retained, so its reset implementation was not reviewed here.
5. **Failure can still leave effects.** Earlier ordinary chunks may already be acknowledged, and the login and device access have happened. The mirror is invalidated, so this session cannot serve a partial or cached result. If an Inbox item is pending, the helper may remain unusable until the ordinary Notesnook app processes it. Repeated login attempts can accumulate new device registrations.

## Effects of a future real session

| Point | State changes or disclosures |
|---|---|
| [Authentication][auth] and [MFA][mfa] | A normal new sign-in exchanges authentication material, possibly sends a code and creates an account session. Core requests notesnook.sync, offline_access and IdentityServerApi. These scopes have no verified read-only boundary. |
| [New device][registration] | In the normal password flow Core resets its own local last-sync time and registers a new device before completing local master-key setup. A late failure can leave a device. This reader has no persistent device ID, so each new login can repeat this. |
| [Each fetch][device] | The server checks the device, registering it if absent or updating its last access. Successful batches and completion can modify delivery bookkeeping. A fetch with no pending IDs may return early. The local process replaces in-memory note records, never the installed app's database. |
| [Refresh and exit][token] | Expiring tokens can be refreshed. Shutdown attempts account logout for the helper token. It does not call device DELETE. Logout can fail, and session or device metadata can remain. |

If absolutely no server-side state changes are acceptable, do not sign in. The two MCP tools limit the connector surface, not the permissions of a normal Notesnook sync session.

[v4]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L216-L236
[defs]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L358-L361
[chunks]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L266-L278
[delivery]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L318-L337
[push]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L100-L128
[device]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Hubs/SyncV2Hub.cs#L238-L255
[deviceService]: https://github.com/streetwriters/notesnook-sync-server/blob/e90f4ed6d770008473ddae2e180c2f8f5c7f990a/Notesnook.API/Services/SyncDeviceService.cs
[pending]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/index.ts#L605-L627
[cleanup]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/index.ts#L309-L339
[merge]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/merger.ts#L226-L345
[auth]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/user-manager.ts#L147-L249
[mfa]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/mfa-manager.ts#L94-L108
[registration]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/sync/devices.ts#L32-L51
[token]: https://github.com/streetwriters/notesnook/blob/bc77ef420aa6622deb16564de8446be33851ce9f/packages/core/src/api/token-manager.ts#L111-L153
