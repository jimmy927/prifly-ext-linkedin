/**
 * The reader's network: connections, received invitations and sending one.
 * Ported from ODI's `recipes/connection.py`, `invitation.py` and `invite.py`;
 * the bodies are ODI's, key for key. The connection and invitation reads are
 * flagship-web React Server Components calls (RSC): their answers are
 * line-delimited JSON that `rsc.ts` reads.
 */

import { API, ORIGIN, type Recipe, recipe } from "./voyager";

const CONNECTIONS_PAGER = "com.linkedin.sdui.pagers.mynetwork.connectionsList";

/** LinkedIn's connection list page size, as ODI steps through it. */
export const CONNECTIONS_PAGE = 10;

/** ODI's `fetch_connection_count`: the Connections screen, whose answer holds `totalConnectionsCount`. */
export function connectionCount(): Recipe {
  return recipe("rsc", "POST", `${ORIGIN}/flagship-web/mynetwork/invite-connect/connections`, {
    $type: "proto.sdui.actions.core.NavigateToScreen",
    screenId: "com.linkedin.sdui.flagshipnav.mynetwork.Connections",
    pageKey: "people_connections",
    presentationStyle: "PresentationStyle_FULL_PAGE",
    presentation: {
      $case: "fullPage",
      fullPage: { $type: "proto.sdui.actions.core.presentation.FullPagePresentation" },
    },
    title: "Connections",
  });
}

const SORT_BINDING = {
  key: "connectionsListSortOption",
  namespace: "connectionsListSortOptionMenu",
};

const SORT_STATE_KEYS = [
  {
    $type: "proto.sdui.StateKey",
    value: "connectionsListSortOption",
    key: { $type: "proto.sdui.Key", value: { $case: "id", id: "connectionsListSortOption" } },
    namespace: "connectionsListSortOptionMenu",
    isEncrypted: false,
  },
];

/**
 * ODI's `sync_connections`: ten connections from `startIndex`, newest first.
 * ODI's `Content-Type`/`Accept` are VOYAGER_RSC without `x-li-rsc-stream`.
 */
export function connections(startIndex: number): Recipe {
  const payload = { startIndex, sortByOptionBinding: SORT_BINDING };
  const body = {
    pagerId: CONNECTIONS_PAGER,
    clientArguments: {
      $type: "proto.sdui.actions.requests.RequestedArguments",
      payload,
      requestedStateKeys: SORT_STATE_KEYS,
      requestMetadata: { $type: "proto.sdui.common.RequestMetadata" },
      states: [
        {
          key: "connectionsListSortOption",
          namespace: "connectionsListSortOptionMenu",
          value: "sortByRecentlyAdded",
        },
      ],
    },
    paginationRequest: {
      $type: "proto.sdui.actions.requests.PaginationRequest",
      pagerId: CONNECTIONS_PAGER,
      requestedArguments: {
        $type: "proto.sdui.actions.requests.RequestedArguments",
        payload,
        requestedStateKeys: SORT_STATE_KEYS,
        requestMetadata: { $type: "proto.sdui.common.RequestMetadata" },
      },
      trigger: {
        $case: "itemDistanceTrigger",
        itemDistanceTrigger: {
          $type: "proto.sdui.actions.requests.ItemDistanceTrigger",
          preloadDistance: 3,
          preloadLength: 250,
        },
      },
      retryCount: 2,
    },
  };
  const made = recipe(
    "rsc",
    "POST",
    `${ORIGIN}/flagship-web/rsc-action/actions/pagination?sduiid=${CONNECTIONS_PAGER}`,
    body,
  );
  delete made.headers["x-li-rsc-stream"];
  return made;
}

/** ODI's `list_received_invitations`: the invitation manager's Received tab. */
export function invitationsReceived(): Recipe {
  return recipe("rsc", "POST", `${ORIGIN}/flagship-web/mynetwork/invitation-manager/received`, {
    $type: "proto.sdui.actions.core.NavigateToScreen",
    screenId: "com.linkedin.sdui.flagshipnav.mynetwork.invitations.InvitationManagerReceived",
    pageKey: "d_flagship3_people_invitations",
    presentationStyle: "PresentationStyle_FULL_PAGE",
    presentation: {
      $case: "fullPage",
      fullPage: { $type: "proto.sdui.actions.core.presentation.FullPagePresentation" },
    },
    title: "Received",
  });
}

/** LinkedIn's longest invitation note (ODI measured it on 2026-09-18; a longer one is refused). */
export const INVITE_NOTE_MAX = 200;

/**
 * ODI's `send_invite`: `verifyQuotaAndCreateV2` to `urn:li:fsd_profile:<profileId>`.
 * No `customMessage` at all without a note, as the web client sends it.
 */
export function sendInvite(profileId: string, note: string, now: number): Recipe {
  const body: Record<string, unknown> = {
    invitee: { inviteeUnion: { memberProfile: `urn:li:fsd_profile:${profileId}` } },
  };
  if (note !== "") body["customMessage"] = note;
  return recipe(
    "rest",
    "POST",
    `${API}/voyagerRelationshipsDashMemberRelationships?action=verifyQuotaAndCreateV2`,
    body,
    { "x-li-page-instance": `urn:li:page:d_flagship3_profile_view_base;${now}` },
  );
}
