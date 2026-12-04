// The launcher shares one lease across all copies of the current sheet or dashboard.
;(() => {
  const url = document.body.dataset.refreshUrl;
  if (!url) return;
  function heartbeat() {
    fetch(url + "/heartbeat", {method: "POST", cache: "no-store", referrerPolicy: "no-referrer"}).catch(() => {});
  }
  heartbeat();
  setInterval(heartbeat, 30_000);
  window.addEventListener("pageshow", heartbeat);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) heartbeat();
  });
})();

function initiativeWriter(request) {
  let retry;
  return async (state, edit) => {
    const command = {encounter_id:state.combat.id, expected_revision:state.combat.revision, edit};
    const signature = JSON.stringify([state.room_id, command.encounter_id, edit]);
    if (retry?.signature !== signature) retry = {signature, body:{room_id:state.room_id,command_id:crypto.randomUUID(),command}};
    try {
      await request("initiative", retry.body);
      retry = null;
    } catch (error) {
      // The room keeps a refused command's answer, so sending the same ID again repeats the refusal.
      if (/revision|review the updated order|invalid|forbidden|rejected|request failed|no longer open/i.test(error.message)) retry = null;
      throw error;
    }
  };
}

;(() => {
  const root = document.getElementById("party-controls");
  if (!root) return;
  const url = document.body.dataset.partyUrl;
  // The DM dashboard shows the panel as one header row, which a <details> can't lay out as flex.
  const panel = document.createElement(document.body.dataset.partyLobby === "true" ? "div" : "details");
  panel.className = "party-panel";
  const title = document.createElement("summary");
  title.textContent = "Party";
  panel.append(title);
  root.append(panel);
  const status = document.createElement("p");
  status.className = "party-status";
  status.setAttribute("role", "status");
  panel.append(status);
  // Connection summary for styling and the sheet's header chip: online, pending, closed or offline.
  function connection(value, waiting = 0) {
    root.dataset.connection = value;
    const chip = document.getElementById("party-chip");
    if (!chip) return;
    chip.hidden = false;
    chip.dataset.connection = value;
    chip.querySelector(".party-chip-text").textContent = {online:"Party", pending:"Connecting", closed:"Party closed", offline:"Party offline", solo:"Solo"}[value];
    const badge = chip.querySelector(".party-chip-count");
    badge.hidden = !waiting;
    badge.textContent = String(waiting);
    chip.setAttribute("aria-label", "Party · " + chip.querySelector(".party-chip-text").textContent
      + (waiting ? " · " + waiting + (waiting === 1 ? " item needs" : " items need") + " your answer" : ""));
  }
  if (!url) {
    root.dataset.connection = "solo";
    status.textContent = "Playing solo. Use Party in the Windows launcher to host or join.";
    if (previewEncounter.current().progress?.partyClock) {
      const solo = document.getElementById("resume-solo-initiative");
      solo.hidden = false;
      solo.onclick = async () => {
        if (await previewEncounter.transact(draft => partyInitiative.release(draft.progress), {undo:false,boundary:true}) === "durable") solo.hidden = true;
      };
    }
    return;
  }
  panel.open = document.body.dataset.partyLobby === "true";
  // The Party chip opens the same dialog on the party with the file tools folded away; the
  // Session button opens it with them showing.
  const tools = document.getElementById("session-tools");
  document.getElementById("party-chip")?.addEventListener("click", () => { panel.open = true; if (tools) tools.open = false; });
  document.querySelector('.command-tools [data-dialog="session-files"]:not(#party-chip)')?.addEventListener("click", () => { if (tools) tools.open = true; });
  const roster = document.createElement("ul");
  roster.className = "party-roster";
  roster.setAttribute("aria-label", "Party members");
  const actions = document.createElement("div");
  actions.className = "party-actions";
  const feedback = document.createElement("p");
  feedback.className = "party-feedback";
  feedback.setAttribute("role", "status");
  panel.append(roster, actions, feedback);
  async function request(action, payload) {
    const response = await fetch(url + "/" + action, {method:"POST", cache:"no-store", referrerPolicy:"no-referrer",
      body: payload !== undefined ? JSON.stringify(payload) : undefined});
    if (!response.ok) throw new Error((await response.text()) || "Party operation unavailable.");
    return response.json();
  }
  const hasSheet = document.body.dataset.partyLobby !== "true";
  const restoreEpoch = hasSheet ? previewEncounter.restoreEpoch() : null;
  const announcements = document.createElement("ul");
  announcements.className = "party-announcements";
  announcements.setAttribute("aria-label", "DM announcements");
  announcements.hidden = true;
  panel.append(announcements);
  const windows = hasSheet ? setupPartyWindows(panel, request, refresh, restoreEpoch) : null;
  const offers = document.createElement("section");
  offers.className = "party-offers";
  const send = document.createElement("form");
  send.hidden = true;
  if (hasSheet) {
    send.className = "focus-form party-send";
    send.innerHTML = `<label>Party member <select name="recipient" required></select></label>
      <label>Offer <select name="kind"><option value="healing">Healing</option><option value="temporary_hp">Temporary HP</option></select></label>
      <label>Amount <input name="amount" type="number" min="1" max="4294967295" required></label>
      <label>Source <input name="source" maxlength="120" required></label>
      <button type="submit">Send to party member</button>`;
    offers.setAttribute("aria-label", "Party offers");
    panel.append(send, offers);
  } else {
    const damageOffers = document.createElement("details");
    const heading = document.createElement("summary");
    heading.textContent = "Damage offers";
    offers.setAttribute("aria-label", "Damage offers");
    damageOffers.hidden = true;
    damageOffers.append(heading, offers);
    panel.append(damageOffers);
    // A pop-out: a click elsewhere or Escape closes it.
    document.addEventListener("click", event => { if (damageOffers.open && !damageOffers.contains(event.target)) damageOffers.open = false; });
    document.addEventListener("keydown", event => { if (event.key === "Escape" && damageOffers.open) damageOffers.open = false; });
  }
  const outgoing = document.createElement("p");
  if (hasSheet) panel.append(outgoing);
  const share = hasSheet ? setupPartySharing(panel, request) : null;
  const tokenLook = hasSheet ? setupTokenLook(request) : null;
  const initiative = hasSheet ? partyInitiative.setup(request, refresh) : setupDmInitiative(request, refresh);
  let view;
  let membersKey = "";
  let offersKey = "";
  let sendRetry;
  let busy = false;
  let refreshPending;
  const writeOffer = (room, command, commandId = crypto.randomUUID()) =>
    request("offer", {room_id: room, command_id: commandId, command});

  function setBusy(value) {
    busy = value;
    railKey = null;
    for (const button of [...send.querySelectorAll("button"), ...offers.querySelectorAll("button")]) {
      button.disabled = value;
    }
  }

  async function perform(work) {
    if (busy) return;
    setBusy(true);
    try { await work(); }
    catch (error) { feedback.textContent = error.message; }
    finally { setBusy(false); await refresh(); }
  }

  send.onsubmit = (event) => {
    event.preventDefault();
    if (busy) return;
    const fields = send.elements;
    const room = view?.room_id;
    const source = fields.source.value.trim();
    if (!room || !source) return;
    const command = {kind: "send", recipient: fields.recipient.value, source,
      effect: {kind: fields.kind.value, amount: fields.amount.valueAsNumber}};
    const signature = JSON.stringify([room, command]);
    if (sendRetry?.signature !== signature) sendRetry = {signature, id: crypto.randomUUID()};
    perform(async () => {
      await writeOffer(room, command, sendRetry.id);
      sendRetry = null;
      fields.amount.value = "";
      feedback.textContent = "Offer sent.";
    });
  };

  async function decide(room, offer, choice, target) {
    const offer_id = offer.offer_id;
    const acknowledge = await previewEncounter.withWriter(async () => {
      if (restoreEpoch !== previewEncounter.restoreEpoch()) throw new Error("A backup was restored. Resume the party from the launcher.");
      if (previewEncounter.received(offer_id)) return true;
      if (choice === "decline") {
        await writeOffer(room, {kind: "decline", offer_id});
        return false;
      }
      if (choice === "retry") return false;
      const grant = offer.effect.kind === "grant" && offer.effect.amount;
      const buff = offer.effect.kind === "buff" && offer.effect.amount;
      const inspiration = offer.effect.kind === "inspiration";
      if (choice === "apply" && grant && !attackModifiers.eligibleTargets(grant.category).has(target)) {
        throw new Error("Choose an eligible attack on your sheet.");
      }
      if (choice === "apply" && !grant && !buff && !inspiration && !encounterTracker.hp(previewEncounter.current())) {
        throw new Error("Set your HP on the combat sheet before accepting this offer.");
      }
      await writeOffer(room, {kind: "claim", offer_id});
      const saved = previewEncounter.receive(offer_id, (draft) => {
        if (choice === "handled") return false;
        const progress = draft.progress ||= previewEncounter.emptyProgress();
        const {kind, amount} = offer.effect;
        if (inspiration) {
          // R117: the DM's award. Already having it still counts as received.
          const sender = (view?.members || []).find(member => member.member_id === offer.sender);
          return characterTrackers.setInspiration(draft, true, "from " + (sender?.name || "the DM"))
            || (previewEncounter.log(draft, "action", "The DM awarded " + characterTrackers.inspirationName(draft) + " (already had it)"), "keeping Inspiration");
        }
        if (buff) {
          // R79: the caster's buff lands on this sheet as an effect with its stat changes.
          const mods = effectControls.fromWire(buff);
          // R104: Invisibility arrives as a condition, so this sheet shows and shares it.
          const condition = effectControls.buffCondition(buff.condition);
          if (!mods && !condition) return false;
          const sender = (view?.members || []).find(member => member.member_id === offer.sender);
          const seconds = Number.isInteger(buff.seconds) && buff.seconds > 0 ? buff.seconds : null;
          progress.effects ||= [];
          progress.effects.push({id: ++progress.sequence, name: condition ? effectControls.conditionName(condition) : offer.source, target: "owner",
            category: condition ? "condition" : "effect", kind: seconds ? "seconds" : "manual", remaining: seconds,
            ...(mods ? {mods} : {}), ...(condition ? {condition} : {}), partyOffer: offer_id,
            notes: (condition ? effectControls.conditionNote(condition, mods) + " · " + offer.source : effectControls.describeMods(mods))
              + (sender ? " · From " + sender.name : "")});
          previewEncounter.log(draft, "action", "Received " + offer.source + (sender ? " from " + sender.name : ""));
          return "applying " + offer.source;
        }
        if (grant) {
          (progress.partyGrants ||= {})[offer_id] = {...grant, target};
          previewEncounter.log(draft, "action", "Accepted " + offer.source);
          return "applying " + offer.source;
        }
        if (kind === "damage") {
          return concentrationControls.applyDamage(draft, amount).changed && "recording party damage";
        }
        const changed = kind === "healing" ? encounterTracker.healOwner(progress, "direct", amount)
          : kind === "temporary_hp" && encounterTracker.grantOwnerTemporaryHp(progress, amount);
        if (!changed) return false;
        const label = kind === "healing" ? "Party healing" : "Party temporary HP";
        previewEncounter.log(draft, kind, `${label} · ${offer.source}`);
        return label.toLowerCase();
      });
      if (saved !== "durable") throw new Error("Could not save the offer in browser storage. Try again.");
      return true;
    }, true);
    if (acknowledge) {
      try { await writeOffer(room, {kind: "accept", offer_id}); }
      catch { throw new Error("Offer saved locally. The receipt will retry when the party is reachable."); }
    }
  }

  // Offers on the encounter rail: incoming damage, healing and temporary HP with what accepting
  // would do to this sheet, short notices when an offer this sheet sent is answered, and the
  // automatic accepts with Undo. Session -> Party keeps the full list and attack grants.
  const HP_KINDS = ["healing", "temporary_hp", "damage"];
  const ownSave = offer => typeof partyInitiative !== "undefined" && partyInitiative.ownSave?.(offer);
  const rail = hasSheet ? document.getElementById("party-offer-rail") : null;
  const answered = new Map();
  const notices = [];
  const autoFailed = new Set();
  let showEarlier = false;
  let railKey;
  function notice(text, undoState = null) {
    // The Undo is bound to the history entry that was latest when the notice appeared (R118).
    notices.push({id: crypto.randomUUID(), text, undoState, undoId: undoState ? previewEncounter.undoEntry()?.id : null});
    if (notices.length > 4) notices.shift();
    railKey = null;
  }
  function offerLine(offer, members, state) {
    const incoming = offer.recipient === state.self_id;
    const other = members.find(member => member.member_id === (incoming ? offer.sender : offer.recipient));
    const who = !other ? "" : other.member_id === state.dm_id ? "the DM" : partyActions.memberLabel(other);
    const what = {healing: "healing", temporary_hp: "temporary HP", damage: "damage"}[offer.effect.kind];
    return offer.source + " · " + offer.effect.amount + " " + what + (who ? (incoming ? " from " : " to ") + who : "");
  }
  // What accepting would do, worked out on a copy of this sheet's HP and concentration.
  function preview(offer) {
    const state = previewEncounter.current();
    const hp = encounterTracker.hp(state);
    if (!hp) return "Set your HP on the sheet first";
    const amount = offer.effect.amount;
    const temporary = hp.temporary || 0;
    if (offer.effect.kind === "damage") {
      const absorbed = Math.min(temporary, amount);
      const current = Math.max(0, hp.current - (amount - absorbed));
      const parts = ["HP " + hp.current + " → " + current + (absorbed ? " (" + absorbed + " from temp HP)" : "")];
      if (current === 0 && hp.current > 0) parts.push("drops you to 0");
      if (state.focus?.active) parts.push(current === 0 ? "ends your concentration" : "Concentration save DC " + Math.max(10, Math.floor(amount / 2)));
      return parts.join(" · ");
    }
    if (offer.effect.kind === "healing") {
      const current = Math.min(hp.max ?? 0xffffffff, hp.current + amount);
      return current === hp.current ? "You're at full HP, so it heals nothing" : "HP " + hp.current + " → " + current;
    }
    return amount <= temporary ? "You already have " + temporary + " temp HP, so it adds nothing" : "Temp HP " + temporary + " → " + amount;
  }
  // R90: the DM calls a rest. Take it opens this sheet's rest dialog; once the player confirms
  // there, the offer is accepted. Skip declines it. A rest already taken counts as handled.
  let calledRest = null;
  function restButtons(offer, state, add) {
    const kind = offer.effect.amount === "long" ? "long" : "short";
    add("Take " + kind + " rest", async () => {
      calledRest = {offer, room: state.room_id};
      document.querySelector('#rest-picker [data-rest="' + kind + '"]').click();
    }, true);
    add("Already rested", () => decide(state.room_id, offer, "handled"));
    if (offer.status === "pending") add("Skip", () => decide(state.room_id, offer, "decline"));
  }
  document.addEventListener("sheet-rest-taken", event => {
    const called = calledRest;
    calledRest = null;
    if (!called || called.offer.effect.amount !== event.detail.kind) return;
    perform(() => decide(called.room, called.offer, "handled").then(() =>
      notice((event.detail.kind === "long" ? "Long" : "Short") + " rest taken. The DM can see you're done.")));
  });
  function renderRail(state, addressed, members) {
    if (!rail || !state) return;
    for (const offer of addressed) {
      if (offer.sender !== state.self_id || !HP_KINDS.includes(offer.effect.kind)) continue;
      const before = answered.get(offer.offer_id);
      if (before === "pending" && ["accepted", "declined"].includes(offer.status)) {
        const other = members.find(member => member.member_id === offer.recipient);
        notice((other ? partyActions.memberLabel(other) : "They") + " " + offer.status + " " + offer.source + " (" + offer.effect.amount + " "
          + {healing: "healing", temporary_hp: "temporary HP", damage: "damage"}[offer.effect.kind] + ")");
      }
      answered.set(offer.offer_id, offer.status);
    }
    const incoming = state.ended ? [] : addressed.filter(offer => offer.recipient === state.self_id
      && HP_KINDS.includes(offer.effect.kind) && ["pending", "claimed"].includes(offer.status)
      && !((sheetSettings.get("autoAcceptOffers") || ownSave(offer)) && offer.status === "pending" && !autoFailed.has(offer.offer_id)));
    const rests = state.ended ? [] : addressed.filter(offer => offer.recipient === state.self_id
      && offer.effect.kind === "rest" && ["pending", "claimed"].includes(offer.status));
    const current = previewEncounter.current();
    const key = JSON.stringify([incoming, rests, notices.map(n => [n.id, n.undoState === current]), busy, current.progress?.hp, current.focus?.active?.id]);
    if (key === railKey) return;
    railKey = key;
    const cards = incoming.map(offer => {
      const card = document.createElement("article");
      card.className = "party-card party-offer-card";
      card.dataset.kind = offer.effect.kind;
      card.dataset.offerId = offer.offer_id;
      const heading = document.createElement("strong");
      heading.textContent = offerLine(offer, members, state);
      const outcome = document.createElement("p");
      outcome.textContent = preview(offer);
      card.append(heading, outcome);
      const action = (label, choice, primary) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.disabled = busy;
        if (primary) button.className = "party-offer-accept";
        button.onclick = () => perform(() => decide(state.room_id, offer, choice).catch(error => { notice(error.message); throw error; }));
        card.append(button);
      };
      if (offer.status === "claimed") {
        action("Apply", "apply", true);
        action("Already handled", "handled");
      } else action("Accept", "apply", true);
      action("Decline", "decline");
      return card;
    });
    for (const offer of rests) {
      const card = document.createElement("article");
      card.className = "party-card party-offer-card";
      card.dataset.kind = "rest";
      card.dataset.offerId = offer.offer_id;
      const heading = document.createElement("strong");
      heading.textContent = "The DM calls a " + (offer.effect.amount === "long" ? "long" : "short") + " rest";
      const outcome = document.createElement("p");
      outcome.textContent = offer.effect.amount === "long"
        ? "Opens your long rest: HP, spells and resources come back."
        : "Opens your short rest: spend Hit Dice and recover short-rest resources.";
      card.append(heading, outcome);
      restButtons(offer, state, (label, work, primary) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.disabled = busy;
        if (primary) button.className = "party-offer-accept";
        button.onclick = () => perform(() => work().catch(error => { notice(error.message); throw error; }));
        card.append(button);
      });
      cards.push(card);
    }
    const lines = notices.map(item => {
      const line = document.createElement("p");
      line.className = "party-offer-notice";
      line.append(item.text);
      if (item.undoState && item.undoState === current) {
        const undo = document.createElement("button");
        undo.type = "button";
        undo.className = "quiet-button";
        undo.textContent = "Undo";
        undo.onclick = () => { item.undoState = null; item.text += " · Undone on this sheet"; railKey = null; previewEncounter.undo(item.undoId || undefined); };
        line.append(" ", undo);
      }
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "quiet-button";
      dismiss.textContent = "×";
      dismiss.setAttribute("aria-label", "Dismiss");
      dismiss.onclick = () => { notices.splice(notices.indexOf(item), 1); railKey = null; renderRail(state, addressed, members); };
      line.append(" ", dismiss);
      return line;
    });
    rail.hidden = !cards.length && !lines.length;
    rail.replaceChildren(...cards, ...lines);
  }
  document.addEventListener("preview-encounter-change", () => { if (view) renderRail(view, view.offers || [], view.members || []); });

  function renderOffers(state) {
    const members = state.members || [];
    const recipients = members.filter(member => member.member_id !== state.self_id && member.member_id !== state.dm_id);
    const nextMembers = JSON.stringify(recipients);
    if (hasSheet) send.hidden = Boolean(state.ended || !recipients.length);
    if (hasSheet && nextMembers !== membersKey) {
      membersKey = nextMembers;
      const field = send.elements.recipient;
      const previous = field.value;
      field.replaceChildren(...recipients.map(member =>
        new Option(partyActions.memberLabel(member) + (member.online ? "" : " · Offline"), member.member_id)));
      if (recipients.some(member => member.member_id === previous)) field.value = previous;
    }
    const addressed = (state.offers || []).filter(offer => offer.effect.kind === "damage"
      || hasSheet && ["healing", "temporary_hp", "grant", "buff", "rest", "inspiration"].includes(offer.effect.kind));
    if (!hasSheet) offers.parentElement.hidden = !addressed.length;
    const open = offer => ["pending", "claimed"].includes(offer.status) || offer.reversal_requested;
    const earlier = addressed.filter(offer => !open(offer)).reverse();
    // The DM's pop-out scrolls, so it lists every offer (playtest 5).
    const listed = [...addressed.filter(open), ...(showEarlier || !hasSheet ? earlier : earlier.slice(0, 3))];
    const nextOffers = JSON.stringify([state.room_id, state.ended, members, addressed, showEarlier]);
    if (nextOffers !== offersKey) {
      offersKey = nextOffers;
      offers.replaceChildren(...listed.map(offer => {
        const row = document.createElement("article");
        row.dataset.offerId = offer.offer_id;
        const incoming = offer.recipient === state.self_id;
        row.className = "party-card";
        row.dataset.kind = offer.effect.kind;
        row.dataset.status = offer.status;
        row.dataset.direction = incoming ? "incoming" : "outgoing";
        const other = members.find(member => member.member_id === (incoming ? offer.sender : offer.recipient));
        const effect = {healing: "healing", temporary_hp: "temporary HP", damage: "damage"}[offer.effect.kind];
        const displayName = other && (hasSheet ? partyActions.memberLabel(other)
          : other.name + " · " + other.member_id.slice(0, 8));
        const names = displayName ? ` · ${incoming ? "From" : "To"} ${displayName}` : "";
        const heading = document.createElement("p");
        const grant = offer.effect.kind === "grant" && offer.effect.amount;
        const buff = offer.effect.kind === "buff" && offer.effect.amount;
        const rest = offer.effect.kind === "rest" && offer.effect.amount;
        const mechanics = offer.effect.kind === "inspiration" ? characterTrackers.inspirationName(previewEncounter.current()) : rest ? (rest === "long" ? "Long rest" : "Short rest") : buff ? effectControls.describeMods(effectControls.fromWire(buff)) || effectControls.conditionName(buff.condition) || "Buff" : grant ? `${grant.category} attack · ${grant.attack} to hit · ${grant.damage} damage · ${{short_rest: "ends on short or long rest", long_rest: "ends on long rest", source_ends: "ends with source"}[grant.end_rule]}` : `${offer.effect.amount} ${effect}`;
        heading.textContent = `${offer.source} · ${mechanics}${names} · ${offer.status[0].toUpperCase() + offer.status.slice(1)}`;
        row.append(heading);
        function action(label, work) {
          const control = document.createElement("button");
          control.type = "button";
          control.textContent = label;
          control.disabled = busy;
          control.onclick = () => perform(work);
          row.append(control);
        }
        let selection;
        if (incoming && grant && ["pending", "claimed"].includes(offer.status)) {
          selection = document.createElement("select");
          selection.setAttribute("aria-label", "Your " + grant.category + " attack");
          selection.add(new Option("Choose your attack…", ""));
          for (const [key, name] of attackModifiers.eligibleTargets(grant.category)) selection.add(new Option(name, key));
          row.append(selection);
        }
        if (incoming && rest && ["pending", "claimed"].includes(offer.status) && !state.ended) {
          restButtons(offer, state, (label, work) => action(label, work));
        } else if (incoming && offer.status === "pending" && !state.ended) {
          action("Accept", () => decide(state.room_id, offer, "apply", selection?.value));
          action("Decline", () => decide(state.room_id, offer, "decline"));
        } else if (incoming && offer.status === "claimed") {
          const note = document.createElement("p");
          note.textContent = "Review this claimed offer on your sheet before applying it.";
          row.append(note);
          action("Apply offer", () => decide(state.room_id, offer, "apply", selection?.value));
          action("Already handled", () => decide(state.room_id, offer, "handled"));
          action("Decline", () => decide(state.room_id, offer, "decline"));
        } else if (!incoming && offer.status === "pending" && !state.ended) {
          action("Withdraw", () => writeOffer(state.room_id, {kind: "withdraw", offer_id: offer.offer_id}));
        }
        if (offer.reversal_requested) {
          const correction = document.createElement("p");
          correction.textContent = incoming ? "The sender requests a correction. Review your activity and use Undo or adjust your sheet." : "Correction requested.";
          row.append(correction);
        } else if (!incoming && offer.status === "accepted" && !grant && !buff && !rest && !state.ended) {
          action("Request reversal", () => writeOffer(state.room_id, {kind: "request_reversal", offer_id: offer.offer_id}));
        }
        if (!open(offer)) row.dataset.earlier = "true";
        return row;
      }));
      if (hasSheet && earlier.length > 3) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "quiet-button party-offers-more";
        toggle.textContent = showEarlier ? "Show only recent offers" : "Show all " + earlier.length + " earlier offers";
        toggle.onclick = () => { showEarlier = !showEarlier; renderOffers(state); };
        offers.append(toggle);
      }
    }
    if (hasSheet) renderRail(state, addressed, members);
    if (hasSheet && !busy) {
      const saved = addressed.find(offer => offer.recipient === state.self_id && offer.status === "claimed"
        && previewEncounter.received(offer.offer_id));
      // A buff from another player applies itself: there is nothing to choose (R79).
      const buff = !saved && !state.ended && addressed.find(offer => offer.recipient === state.self_id
        && ["buff", "inspiration"].includes(offer.effect.kind) && offer.status === "pending");
      // R105: damage from a save the player answered on this sheet applies itself too.
      const automatic = !saved && !buff && !state.ended
        && encounterTracker.hp(previewEncounter.current())
        && addressed.find(offer => offer.recipient === state.self_id && offer.status === "pending"
          && HP_KINDS.includes(offer.effect.kind) && !autoFailed.has(offer.offer_id)
          && (sheetSettings.get("autoAcceptOffers") || ownSave(offer)));
      if (buff) {
        setBusy(true);
        decide(state.room_id, buff, "apply")
          .then(() => {
            if (buff.effect.kind !== "inspiration") return;
            const text = "The DM gave you " + characterTrackers.inspirationName(previewEncounter.current()) + ".";
            notice(text);
            document.getElementById("encounter-status").textContent = text;
          })
          .catch(error => { feedback.textContent = error.message; })
          .finally(() => { setBusy(false); renderRail(view, view.offers || [], view.members || []); });
      } else if (automatic) {
        setBusy(true);
        const text = offerLine(automatic, members, state);
        const outcome = preview(automatic);
        decide(state.room_id, automatic, "apply")
          .then(() => notice("Applied automatically · " + text + (outcome ? " · " + outcome : ""), previewEncounter.current()))
          .catch(error => { autoFailed.add(automatic.offer_id); feedback.textContent = error.message; })
          .finally(() => { setBusy(false); renderRail(view, view.offers || [], view.members || []); });
      } else if (saved) {
        setBusy(true);
        decide(state.room_id, saved, "retry").catch(error => { feedback.textContent = error.message; })
          .finally(() => { setBusy(false); });
      }
    }
  }
  async function syncActions(state) {
    if (restoreEpoch !== previewEncounter.restoreEpoch()) return;
    if (partyActions.hasEndedSource(previewEncounter.current(), previewEncounter.delivery())) {
      await previewEncounter.transact(() => true);
    }
    for (const offer of state.offers || []) {
      if (!["grant", "buff"].includes(offer.effect.kind) || offer.recipient !== state.self_id || offer.status !== "ended") continue;
      const receipt = "end:" + offer.offer_id;
      if (previewEncounter.received(receipt)) continue;
      await previewEncounter.withWriter(() => {
        if (previewEncounter.received(receipt)) return;
        const remove = offer.effect.kind === "buff" ? draft => {
          const effect = effectControls.entries(draft).find(entry => entry.partyOffer === offer.offer_id);
          if (!effect || !effectControls.active(effect)) return false;
          effect.ended = true;
          effect.endedBySource = true;
          return true;
        } : draft => {
          if (!draft.progress?.partyGrants?.[offer.offer_id]) return false;
          delete draft.progress.partyGrants[offer.offer_id];
          return true;
        };
        const result = previewEncounter.receive(receipt, draft => {
          if (!remove(draft)) return false;
          previewEncounter.log(draft, "expiration", offer.source + " ended");
          return true;
        }, {undo: false, rebase: remove});
        if (result !== "durable") throw new Error("Could not save the ended grant. Retrying.");
      }, true);
    }
    const entries = Object.entries(previewEncounter.delivery().outbox || {})
      .filter(([, entry]) => entry.room === state.room_id && entry.sender === state.self_id);
    // A restored or offline source can end before its original send leaves the sheet.
    // Publish its end first so that late delivery reaches the room already ended.
    const ending = new Set(entries.filter(([, entry]) => entry.command.kind === "end_grant")
      .map(([, entry]) => entry.command.grant_id));
    const ready = entries.filter(([, entry]) => !ending.has(entry.command.effect?.amount?.grant_id));
    const results = await Promise.allSettled(ready.map(async ([id, entry]) => {
      if (!state.ended) await writeOffer(entry.room, entry.command, id);
      await previewEncounter.finishCommand(id);
    }));
    const waiting = ready.filter((_, index) => results[index].status === "rejected").map(([, {command}]) => {
      const recipient = state.members?.find(member => member.member_id === command.recipient);
      return command.kind === "send" ? command.source + (recipient ? " → " + recipient.name : "") : "Ending grant";
    });
    outgoing.textContent = waiting.length ? "Waiting to deliver · " + waiting.join(", ") + ". Retrying." : "";
  }

  let last = "";
  function button(label, action, confirmText, parent = actions) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label;
    parent.append(b);
    b.onclick = async () => {
      if (confirmText && !window.confirm(confirmText)) return;
      b.disabled = true;
      try {
        const result = await request(action);
        if (action === "invite") {
          await navigator.clipboard.writeText(result.invite);
          feedback.textContent = "Invitation copied.";
          if (!hasSheet) setTimeout(() => { if (feedback.textContent === "Invitation copied.") feedback.textContent = ""; }, 4000);
        } else feedback.textContent = "";
        await refresh();
      } catch (error) { feedback.textContent = error.message; }
      finally { b.disabled = false; }
    };
  }
  function roomMenu() {
    const menu = document.createElement("details");
    menu.className = "party-room-menu";
    const summary = document.createElement("summary");
    summary.textContent = "Room";
    const list = document.createElement("div");
    list.className = "party-room-list";
    menu.append(summary, list);
    actions.append(menu);
    list.addEventListener("click", event => { if (event.target.closest("button")) menu.open = false; });
    return list;
  }
  if (!hasSheet) {
    document.addEventListener("click", event => {
      for (const menu of actions.querySelectorAll(".party-room-menu[open]")) if (!menu.contains(event.target)) menu.open = false;
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      for (const menu of actions.querySelectorAll(".party-room-menu[open]")) { menu.open = false; menu.querySelector("summary").focus(); }
    });
  }
  async function loadState() {
    try {
      const state = await request("state");
      view = state;
      if (hasSheet) share(state);
      if (hasSheet) tokenLook(state);
      else renderDmParty(state);
      if (hasSheet) partyActions.setRoom(state);
      status.textContent = state.state + (state.role === "dm" ? " as DM" : "");
      roster.replaceChildren(...(state.members || []).map(member => {
        const item = document.createElement("li");
        item.textContent = member.name + (member.member_id === state.self_id ? " (you)" : "") + (member.online ? "" : " · Offline");
        if (member.look && window.partyAvatar) item.prepend(window.partyAvatar.make(member.look, member.name));
        item.dataset.presence = member.online ? "online" : "offline";
        if (member.member_id === state.dm_id) item.dataset.role = "dm";
        return item;
      }));
      const waiting = (state.questions || []).length + (state.offers || []).filter(offer => offer.recipient === state.self_id
        && (offer.status === "pending" || offer.status === "claimed")).length;
      connection(state.ended ? "closed" : /^(Connecting|Reconnecting)/.test(state.state) ? "pending" : "online", hasSheet ? waiting : 0);
      await initiative(state).catch(error => { feedback.textContent = error.message; });
      announcements.hidden = !state.announcements?.length;
      announcements.replaceChildren(...(state.announcements || []).map(text => {
        const item = document.createElement("li");
        item.textContent = text;
        return item;
      }));
      windows?.render(state);
      renderOffers(state);
      if (windows) await windows.sync(state).catch(error => { feedback.textContent = error.message; });
      if (hasSheet) await syncActions(state).catch(error => { feedback.textContent = error.message; });
      const key = JSON.stringify([state.role,state.ended,state.open]);
      if (key === last) return;
      last = key; actions.replaceChildren();
      if (state.ended) return;
      if (state.role === "guest") button("Leave party","leave","Leave this party?");
      else if (state.role === "host" || state.role === "dm") {
        if (state.open) button("Copy invite","invite");
        // The DM's header keeps one row (playtest 6): the rarer room controls fold into a Room menu.
        const menu = hasSheet ? actions : roomMenu();
        button(state.open ? "Replace invite" : "Open invitations","rotate",undefined,menu);
        if (state.open) button("Close invitations","seal",undefined,menu);
        button("End room","end","End membership for everyone in this room?",menu);
      }
    } catch {
      view = null;
      windows?.render(null);
      announcements.hidden = true;
      await initiative(null);
      if (hasSheet) share(null);
      else renderDmParty(null);
      if (hasSheet) partyActions.setRoom(null);
      renderOffers({ended: true});
      status.textContent = "Party helper disconnected. Resume from the launcher.";
      connection("offline");
      roster.replaceChildren(); actions.replaceChildren(); last = "";
    }
  }
  async function refresh() {
    if (!refreshPending) refreshPending = loadState().finally(() => { refreshPending = null; });
    return refreshPending;
  }
  async function poll() {
    await refresh();
    setTimeout(poll, 600);
  }
  panel.addEventListener("toggle", () => { if (panel.open) refresh(); });
  poll();
})();

// The player's class and round portrait go to the DM's tracker for their Owlbear token. Sent
// again after every reconnect (a new publication session) and whenever the portrait changes.
function setupTokenLook(request) {
  let session = null;
  let sent = null;
  let busy = false;
  let again = false;
  async function send() {
    if (!session || !window.portraitToken) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const look = await window.portraitToken.look();
      const signature = JSON.stringify([session, look]);
      if (signature !== sent) {
        await request("token", look);
        sent = signature;
      }
    } catch {
      // Older DM helpers do not know this request; the token then keeps the class icon.
    } finally {
      busy = false;
      if (again) { again = false; void send(); }
    }
  }
  window.portraitToken?.onChange(() => { void send(); });
  return state => {
    const next = state?.dm_id && state.self_id && !state.ended ? state.publication_session || null : null;
    if (next !== session) { session = next; void send(); }
  };
}

// End-of-fight recap (R86) from the room's fight log, shared by the DM dashboard and the
// player sheet. Players' logs already name hidden enemies "A hidden creature".
function fightRecap(log) {
  const entries = Array.isArray(log) ? log : [];
  if (!entries.length) return null;
  const rounds = Math.max(1, ...entries.map(entry => entry.round || 1));
  const party = new Map();
  const person = named => {
    const key = named.member_id || named.id;
    if (!party.has(key)) party.set(key, {name: named.name, dealt: 0, taken: 0, healed: 0, temp: 0, regained: 0, best: null, downs: [], spells: [], reactions: []});
    return party.get(key);
  };
  const defeated = [], lairs = [];
  let unattributed = 0, enemyDamage = 0, otherToParty = 0;
  // R94: damage the party took, by the enemy whose turn it was (or the named attacker).
  const enemies = new Map();
  for (const entry of entries) {
    if (entry.kind === "damage") {
      if (entry.to.enemy) {
        enemyDamage += entry.amount;
        if (entry.by && !entry.by.enemy) {
          const who = person(entry.by);
          who.dealt += entry.amount;
          if (!who.best || entry.amount > who.best.amount) who.best = {amount: entry.amount, what: entry.what, to: entry.to.name};
        } else if (!entry.by) unattributed += entry.amount;
      } else {
        person(entry.to).taken += entry.amount;
        if (entry.by?.enemy) enemies.set(entry.by.name, (enemies.get(entry.by.name) || 0) + entry.amount);
        else if (!entry.by) otherToParty += entry.amount;
      }
    } else if (entry.kind === "heal" && entry.temp) {
      // Temporary HP a player gave another (R101). It isn't HP regained.
      if (entry.by && !entry.by.enemy && !entry.to.enemy) person(entry.by).temp += entry.amount;
    } else if (entry.kind === "heal") {
      if (!entry.to.enemy) person(entry.to).regained += entry.amount;
      // Healing yourself shows only as HP regained.
      if (entry.by && !entry.by.enemy && !entry.to.enemy && (entry.by.member_id || entry.by.id) !== (entry.to.member_id || entry.to.id)) person(entry.by).healed += entry.amount;
    } else if (entry.kind === "down") {
      defeated.push(entry.who.name);
      if (entry.by && !entry.by.enemy) person(entry.by).downs.push(entry.who.name);
    } else if (entry.kind === "spell") person(entry.by).spells.push(entry.spell);
    else if (entry.kind === "reaction") person(entry.by).reactions.push(entry.note);
    else if (entry.kind === "lair") lairs.push(entry.action);
  }
  const count = list => {
    const tally = new Map();
    for (const item of list) tally.set(item, (tally.get(item) || 0) + 1);
    return [...tally].map(([name, n]) => n > 1 ? name + " ×" + n : name).join(", ");
  };
  const lines = [];
  lines.push(rounds + (rounds === 1 ? " round" : " rounds") + " · " + defeated.length + (defeated.length === 1 ? " enemy" : " enemies") + " defeated" + (enemyDamage ? " · " + enemyDamage + " damage to enemies" : ""));
  if (defeated.length) lines.push("Defeated: " + count(defeated));
  const people = [...party.values()].sort((a, b) => b.dealt - a.dealt || a.name.localeCompare(b.name));
  for (const who of people) {
    const parts = [];
    if (who.dealt) parts.push("dealt " + who.dealt);
    if (who.best) parts.push("biggest hit " + who.best.amount + (who.best.what ? " (" + who.best.what + ")" : "") + " on " + who.best.to);
    if (who.downs.length) parts.push("finished " + count(who.downs));
    if (who.taken) parts.push("took " + who.taken);
    if (who.healed) parts.push("healed " + who.healed);
    if (who.temp) parts.push("gave " + who.temp + " temp HP");
    if (who.regained) parts.push("regained " + who.regained + " HP");
    if (who.spells.length) parts.push("cast " + count(who.spells));
    if (who.reactions.length) parts.push("reacted with " + count(who.reactions));
    if (parts.length) lines.push(who.name + ": " + parts.join(" · "));
  }
  if (unattributed) lines.push("Other damage to enemies: " + unattributed);
  if (enemies.size) lines.push("Enemy damage to the party: " + [...enemies].sort((a, b) => b[1] - a[1]).map(([name, n]) => name + " " + n).join(" · "));
  if (otherToParty) lines.push("Other damage to the party: " + otherToParty);
  if (lairs.length) lines.push("Lair actions: " + count(lairs));
  return {rounds, defeated, people, enemyDamage, enemies: [...enemies].sort((a, b) => b[1] - a[1]), lines, text: lines.join("\n")};
}

// End-of-fight pop-up (R101): the recap as award tiles and a party table with the top value in
// each column marked, over a short burst of confetti. Shared by the DM dashboard and the player
// sheet. Esc, Close or a click outside the card dismisses it.
const recapPopup = (() => {
  let dialog, confettiStop = () => {};
  const STYLE = `
#recap-popup { width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: transparent; box-shadow: none; overflow: hidden; color: var(--text, #f0f4f9); }
#recap-popup[open] { display: grid; place-items: center; }
#recap-popup::backdrop { background: rgb(5 9 15 / .72); }
#recap-popup canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.recap-card { position: relative; width: min(760px, calc(100vw - 24px)); max-height: calc(100dvh - 32px); overflow: auto; padding: 18px 20px 16px;
  border: 1px solid var(--line-hover, #52647b); border-radius: 12px; background: var(--panel, #131c28); box-shadow: 0 24px 70px rgb(0 0 0 / .6);
  animation: recap-in .28s cubic-bezier(.2, .8, .3, 1.2); }
@keyframes recap-in { from { opacity: 0; transform: translateY(10px) scale(.97); } }
#recap-popup .recap-card > header { display: block; position: static; text-align: center; margin: 0 0 14px; padding: 0; border: 0; background: none; }
#recap-popup .recap-card h2 { display: block; margin: 0; text-align: center; font: 600 26px var(--serif, Georgia, serif); color: var(--gold, #efc576); letter-spacing: .01em; }
.recap-card header p { margin: 4px 0 0; color: var(--muted, #b9c7d7); }
.recap-awards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin: 0 0 14px; padding: 0; list-style: none; }
.recap-awards li { padding: 8px 10px; border: 1px solid var(--line, #354458); border-radius: 9px; background: var(--well, #0f1722); }
.recap-awards .recap-award-label { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted, #b9c7d7); }
.recap-awards strong { display: block; font-size: 15px; margin-top: 2px; overflow-wrap: anywhere; }
.recap-awards .recap-award-value { font: 600 22px/1.2 var(--serif, Georgia, serif); color: var(--gold, #efc576); font-variant-numeric: tabular-nums; }
.recap-awards .recap-award-note { display: block; font-size: 12px; color: var(--muted, #b9c7d7); overflow-wrap: anywhere; }
.recap-awards li[data-tone=hurt] .recap-award-value { color: var(--red, #ef7b70); }
.recap-awards li[data-tone=heal] .recap-award-value { color: var(--green, #79d39a); }
.recap-awards li[data-tone=foe] .recap-award-value { color: var(--violet, #b9a2f5); }
.recap-table-wrap { overflow-x: auto; border: 1px solid var(--line, #354458); border-radius: 9px; }
.recap-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.recap-table th, .recap-table td { padding: 6px 8px; text-align: right; white-space: nowrap; border-bottom: 1px solid var(--line, #354458); }
.recap-table tr:last-child td { border-bottom: 0; }
.recap-table th { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; color: var(--muted, #b9c7d7); background: var(--well, #0f1722); }
.recap-table th:first-child, .recap-table td:first-child { text-align: left; }
.recap-table td:first-child { font-weight: 600; white-space: normal; }
.recap-table td.recap-zero { color: var(--faint, #8797ab); }
.recap-bar { display: block; height: 3px; margin-top: 3px; margin-left: auto; border-radius: 2px; background: var(--line-hover, #4b5f74); }
.recap-table td.recap-top { color: var(--gold, #efc576); font-weight: 700; background: rgb(239 197 118 / .1); }
.recap-table td.recap-top .recap-bar { background: var(--gold, #efc576); }
.recap-table td.recap-top[data-tone=hurt] { color: var(--red, #ef7b70); background: rgb(239 123 112 / .1); }
.recap-table td.recap-top[data-tone=hurt] .recap-bar { background: var(--red, #ef7b70); }
.recap-table td.recap-top[data-tone=heal] { color: var(--green, #79d39a); background: rgb(121 211 154 / .1); }
.recap-table td.recap-top[data-tone=heal] .recap-bar { background: var(--green, #79d39a); }
.recap-table td.recap-top::before { content: "★ "; font-size: 11px; }
.recap-extra { margin: 10px 0 0; font-size: 13px; color: var(--muted, #b9c7d7); }
.recap-extra b { color: var(--text, #f0f4f9); font-weight: 600; }
.recap-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.recap-actions button { padding: 6px 14px; }
.recap-actions button.recap-close { border-color: var(--gold, #efc576); color: var(--gold, #efc576); }
@media (prefers-reduced-motion: reduce) { .recap-card { animation: none; } }
`;
  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function setup() {
    if (dialog) return dialog;
    const style = element("style", STYLE);
    style.id = "recap-popup-style";
    document.head.append(style);
    dialog = element("dialog");
    dialog.id = "recap-popup";
    dialog.setAttribute("aria-labelledby", "recap-popup-title");
    // A click on the dimmed area around the card closes it.
    dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("close", () => confettiStop());
    document.body.append(dialog);
    return dialog;
  }
  const names = list => list.length > 2 ? list.slice(0, -1).join(", ") + " and " + list.at(-1) : list.join(" and ");
  // Everyone tied for the top of a measure, or none when nobody scored.
  function leaders(people, value) {
    const best = Math.max(0, ...people.map(value));
    return best > 0 ? {best, who: people.filter(who => value(who) === best)} : null;
  }
  function awards(recap) {
    const people = recap.people;
    const tiles = [];
    const add = (label, top, note, tone) => top && tiles.push({label, name: names(top.who.map(who => who.name)), value: top.best, note, tone});
    add("Most damage dealt", leaders(people, who => who.dealt));
    const hit = leaders(people, who => who.best?.amount || 0);
    if (hit) {
      const best = hit.who[0].best;
      add("Biggest hit", hit, hit.who.length === 1 ? (best.what ? best.what + " on " : "on ") + best.to : "");
    }
    add("Most finishing blows", leaders(people, who => who.downs.length));
    add("Took the most damage", leaders(people, who => who.taken), "", "hurt");
    const healer = leaders(people, who => who.healed + who.temp);
    if (healer) {
      const one = healer.who.length === 1 ? healer.who[0] : null;
      add("Top healer", healer, one && one.healed && one.temp ? one.healed + " healing + " + one.temp + " temp HP" : one?.temp ? "temp HP" : "", "heal");
    }
    if (recap.enemies?.length) {
      const [name, amount] = recap.enemies[0];
      tiles.push({label: "Hardest-hitting foe", name, value: amount, note: "damage to the party", tone: "foe"});
    }
    return tiles;
  }
  const COLUMNS = [
    ["Damage dealt", who => who.dealt],
    ["Biggest hit", who => who.best?.amount || 0],
    ["Finishing blows", who => who.downs.length],
    ["Damage taken", who => who.taken, "hurt"],
    ["Healing given", who => who.healed, "heal"],
    ["Temp HP given", who => who.temp, "heal"],
    ["HP regained", who => who.regained, "heal"],
    ["Spells", who => who.spells.length],
    ["Reactions", who => who.reactions.length],
  ];
  function table(people) {
    const columns = COLUMNS.filter(([, value]) => people.some(who => value(who) > 0));
    if (!people.length || !columns.length) return null;
    const head = element("tr");
    head.append(element("th", "Player"), ...columns.map(([label]) => {
      const cell = element("th", label);
      cell.scope = "col";
      return cell;
    }));
    const body = columns.map(([, value]) => Math.max(...people.map(value)));
    const rows = people.map(who => {
      const row = element("tr");
      row.append(element("td", who.name), ...columns.map(([label, value, tone], i) => {
        const amount = value(who);
        const cell = element("td", String(amount), amount ? "" : "recap-zero");
        if (amount && amount === body[i]) {
          cell.classList.add("recap-top");
          if (tone) cell.dataset.tone = tone;
          cell.title = "Most " + label.toLowerCase();
        }
        if (amount) {
          const bar = element("span", null, "recap-bar");
          bar.style.width = Math.max(8, Math.round(amount / body[i] * 100)) + "%";
          cell.append(bar);
        }
        return cell;
      }));
      return row;
    });
    const wrap = element("div", null, "recap-table-wrap");
    const grid = element("table", null, "recap-table");
    const thead = element("thead"), tbody = element("tbody");
    thead.append(head);
    tbody.append(...rows);
    grid.append(thead, tbody);
    wrap.append(grid);
    return wrap;
  }
  // A light burst from the top of the screen that falls for a few seconds and stops.
  function confetti(canvas) {
    confettiStop();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const scale = window.devicePixelRatio || 1;
    const width = canvas.width = innerWidth * scale, height = canvas.height = innerHeight * scale;
    const colors = ["#efc576", "#8bdfc2", "#b9a2f5", "#ef7b70", "#79d39a", "#f4ebd6"];
    const pieces = Array.from({length: 140}, () => ({
      x: width * (.15 + Math.random() * .7), y: -Math.random() * height * .4,
      vx: (Math.random() - .5) * 5 * scale, vy: (2 + Math.random() * 3) * scale,
      size: (5 + Math.random() * 6) * scale, turn: Math.random() * 6, spin: (Math.random() - .5) * .3,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));
    const start = performance.now();
    let frame, last = start;
    const draw = now => {
      const age = now - start;
      // Steps are per 60 Hz frame, so fast and slow screens fall at the same speed.
      const step = Math.min(3, (now - last) / 16.7);
      last = now;
      context.clearRect(0, 0, width, height);
      context.globalAlpha = age < 2600 ? 1 : Math.max(0, 1 - (age - 2600) / 900);
      for (const p of pieces) {
        p.x += p.vx * step; p.y += p.vy * step; p.vx *= .99 ** step; p.vy += .05 * scale * step; p.turn += p.spin * step;
        context.save();
        context.translate(p.x, p.y);
        context.rotate(p.turn);
        context.fillStyle = p.color;
        context.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2 * Math.abs(Math.cos(p.turn * 2)) + 1);
        context.restore();
      }
      if (age < 3500) frame = requestAnimationFrame(draw);
      else context.clearRect(0, 0, width, height);
    };
    frame = requestAnimationFrame(draw);
    confettiStop = () => { cancelAnimationFrame(frame); context.clearRect(0, 0, width, height); };
  }
  // actions: [{label, run}] buttons beside Close, such as Copy or Add to Journal.
  function show(recap, {actions = [], celebrate = true} = {}) {
    if (!recap) return;
    const host = setup();
    const canvas = element("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const card = element("div", null, "recap-card");
    const header = element("header");
    const title = element("h2", "Fight complete");
    title.id = "recap-popup-title";
    header.append(title, element("p", recap.lines[0]));
    card.append(header);
    const tiles = awards(recap);
    if (tiles.length) {
      const list = element("ul", null, "recap-awards");
      list.append(...tiles.map(tile => {
        const item = element("li");
        if (tile.tone) item.dataset.tone = tile.tone;
        item.append(element("span", tile.label, "recap-award-label"), element("strong", tile.name),
          element("span", String(tile.value), "recap-award-value"));
        if (tile.note) item.append(element("span", tile.note, "recap-award-note"));
        return item;
      }));
      card.append(list);
    }
    const grid = table(recap.people);
    if (grid) card.append(grid);
    const extra = (label, text) => {
      const line = element("p", null, "recap-extra");
      line.append(element("b", label + ": "), text);
      card.append(line);
    };
    const tally = new Map();
    for (const name of recap.defeated) tally.set(name, (tally.get(name) || 0) + 1);
    if (tally.size) extra("Defeated", [...tally].map(([name, n]) => n > 1 ? name + " ×" + n : name).join(", "));
    if (recap.enemies?.length > 1) extra("Enemy damage to the party", recap.enemies.map(([name, n]) => name + " " + n).join(" · "));
    const bar = element("div", null, "recap-actions");
    for (const action of actions) {
      const button = element("button", action.label);
      button.type = "button";
      button.onclick = () => action.run(button);
      bar.append(button);
    }
    const close = element("button", "Close", "recap-close");
    close.type = "button";
    close.onclick = () => host.close();
    bar.append(close);
    card.append(bar);
    host.replaceChildren(canvas, card);
    if (!host.open) host.showModal();
    close.focus();
    if (celebrate) confetti(canvas);
  }
  return {show, close: () => dialog?.open && dialog.close(), isOpen: () => Boolean(dialog?.open)};
})();

// Condition rules on hover (R102): a short summary of each standard condition, written for this
// app from the SRD (CC BY 4.0). Both the DM dashboard and the player sheet load this file.
// Where the 2024 rules differ in a way that matters at the table, the summary says so.
// These are function declarations so scripts earlier in the bundle can call them while loading.
function conditionRules() {
  return conditionRules.table ||= {
  blinded: "Can't see; fails checks that need sight. Attacks against it have advantage; its attacks have disadvantage.",
  charmed: "Can't attack the charmer or target it with harmful abilities or magic. The charmer has advantage on social checks with it.",
  deafened: "Can't hear; fails checks that need hearing.",
  exhaustion: "2014: levels 1–6 (disadvantage on checks, speed halved, disadvantage on attacks and saves, HP max halved, speed 0, death). 2024: each level is −2 to d20 tests and −5 ft speed; level 6 is death. A long rest removes one level.",
  frightened: "Disadvantage on checks and attacks while the source of its fear is in sight. Can't willingly move closer to it.",
  grappled: "Speed 0. Ends if the grappler is incapacitated or it is moved out of reach. 2024: also disadvantage on attacks against anyone but the grappler.",
  incapacitated: "Can't take actions or reactions. 2024: also no bonus actions, concentration breaks, can't speak, and disadvantage on initiative.",
  invisible: "Can't be seen without magic or a special sense. Attacks against it have disadvantage; its attacks have advantage.",
  paralyzed: "Incapacitated; can't move or speak. Fails Strength and Dexterity saves. Attacks against it have advantage, and hits from within 5 ft are critical hits.",
  petrified: "Turned to stone: incapacitated, can't move or speak, unaware. Attacks against it have advantage. Fails Strength and Dexterity saves. Resistance to all damage; immune to poison and disease.",
  poisoned: "Disadvantage on attack rolls and ability checks.",
  prone: "Can only crawl unless it spends half its speed to stand. Its attacks have disadvantage. Attacks against it have advantage within 5 ft and disadvantage from farther away.",
  restrained: "Speed 0. Its attacks have disadvantage; attacks against it have advantage. Disadvantage on Dexterity saves.",
  stunned: "Incapacitated; can't move. Fails Strength and Dexterity saves. Attacks against it have advantage. 2014: can speak only falteringly.",
  unconscious: "Incapacitated, can't move or speak, unaware; drops what it holds and falls prone. Fails Strength and Dexterity saves. Attacks against it have advantage, and hits from within 5 ft are critical hits.",
  concentrating: "Taking damage calls for a Constitution save, DC 10 or half the damage (whichever is higher; 2024 caps it at 30). Incapacitation or casting another concentration spell ends it.",
  };
}
function conditionRule(name) {
  const key = String(name || "").trim().toLowerCase().replace(/\s*\(.*\)$/, "").replace(/\s+\d+$/, "");
  return conditionRules()[key] || "";
}
// Gives a condition chip its rule as a hover tooltip. Leaves other chips alone.
function withConditionRule(element, name) {
  const rule = conditionRule(name);
  if (rule) {
    element.title = (name.trim() + ": " + rule);
    element.classList.add("has-rule");
  }
  return element;
}
