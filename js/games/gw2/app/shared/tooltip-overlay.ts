import { MODIFIER_EFFECT_ICONS, tooltipFactIcon } from '#gw2/app/shared/icons.js';
import { tooltipDecimal, type SimulationTooltip } from '#gw2/app/shared/simulation-tooltip.js';
import type { CatalogEntity, Skill, TooltipFact } from '#gw2/platform/skills/types.js';
import { escapeHtml as esc } from '#ui/shared/html.js';

/** Keep descriptions local and escape both text and wiki titles before putting them in markup. */
export function wikiTooltipAttributes(
  name: unknown,
  description: unknown = '',
  wikiName: unknown = name,
  facts: readonly TooltipFact[] = [],
  factTabs: SimulationTooltip['factTabs'] = [],
  factSections: SimulationTooltip['factSections'] = []
): string {
  if (!name || name === 'None') return '';

  return `data-wiki-name="${esc(name)}" data-wiki-description="${esc(String(description ?? ''))}" data-wiki-page="${esc(wikiName)}" data-wiki-effects="${esc(JSON.stringify(facts))}" data-wiki-effect-tabs="${esc(JSON.stringify(factTabs))}" data-wiki-effect-sections="${esc(JSON.stringify(factSections))}"`;
}

/** One recharge badge in the card heading. A tab index limits a trait timer to that tab. */
interface HeadingTimer {
  name: string;
  seconds: string;
  label?: string;
  tab?: number;
}

/** Store skill recharge and trait trigger timers on the control that opens the card. */
function rechargeAttributes(timers: readonly HeadingTimer[]): string {
  return timers.length ? ` data-wiki-recharges="${esc(JSON.stringify(timers))}"` : '';
}

/** Renders a locally described model; the selected simulation definitions own every numeric fact. */
export function skillTooltipAttributes(
  skill: Skill,
  tooltip: SimulationTooltip,
  { details = '', detailsTitle = '', notice = '' }: { details?: string; detailsTitle?: string; notice?: string } = {}
): string {
  const description = [
    tooltip.description,
    tooltip.incomplete ? 'This tooltip does not yet describe every simulated effect.' : ''
  ]
    .filter(Boolean)
    .join('\n');
  const recharge = tooltip.facts.find((fact) =>
    ['Base recharge', 'Base ammunition recharge', 'Recharge', 'Ammunition recharge'].includes(fact.name)
  );
  // Resource costs share the heading badge, leaving effect rows for the skill's outcomes.
  const resource = tooltip.facts.find((fact) =>
    ['Base energy cost', 'Energy cost', 'Initiative cost'].includes(fact.name)
  );
  // Builder upkeep belongs beside cast timing; the skill effect list describes what the skill does.
  const upkeep =
    detailsTitle === 'Cast details'
      ? tooltip.facts.find((fact) => fact.name === 'Energy upkeep per second')
      : undefined;
  const detailLines = [details.trim(), upkeep ? `Energy upkeep: ${upkeep.detail}/s` : ''].filter(Boolean).join('\n');
  // The heading badge reads the selected model, so it cannot retain an obsolete catalog cooldown after a patch switch.
  return (
    wikiTooltipAttributes(
      skill.displayName || skill.name,
      description,
      tooltip.wikiPage || skill.displayName || skill.name,
      // Heading costs use the selected model and appear only once, beside the skill name.
      tooltip.facts.filter((fact) => fact !== recharge && fact !== resource && fact !== upkeep),
      tooltip.factTabs,
      tooltip.factSections
    ) +
    (resource && (Number(resource.detail) > 0 || resource.name === 'Energy cost')
      ? ` data-wiki-resource="${esc(resource.detail)}" data-wiki-resource-label="${esc(resource.name)}"`
      : '') +
    rechargeAttributes(
      recharge
        ? [
            {
              name: recharge.name,
              seconds: recharge.detail.replace(/s$/, ''),
              label: recharge.name.startsWith('Base ') ? 'Base' : undefined
            }
          ]
        : []
    ) +
    (detailLines ? ` data-wiki-details="${esc(detailLines)}" data-wiki-details-title="${esc(detailsTitle)}"` : '') +
    (notice ? ` data-wiki-notice="${esc(notice)}"` : '')
  );
}

/** Trait presentation has its own identity namespace and never merges imported fact strings. */
export function traitTooltipAttributes(trait: CatalogEntity, tooltip: SimulationTooltip): string {
  const description = [
    tooltip.description,
    tooltip.incomplete ? 'This tooltip does not yet describe every simulated effect.' : ''
  ]
    .filter(Boolean)
    .join('\n');
  const cooldowns: HeadingTimer[] = [];
  // Tab timers follow the selected tab. Persistent sections identify their triggers in the heading.
  const effectRows = (facts: readonly TooltipFact[], section?: string, tab?: number) =>
    facts.filter((fact) => {
      if (fact.internalCooldownSeconds == null) return true;

      const name = section ? `${section}: ${fact.name}` : fact.name;
      // Round like the fact rows so a computed interval cannot show floating-point noise.
      cooldowns.push({ name, seconds: tooltipDecimal(fact.internalCooldownSeconds), label: name, tab });

      return false;
    });
  const facts = effectRows(tooltip.facts);
  const tabs = tooltip.factTabs?.map((tab, index) => ({ ...tab, facts: effectRows(tab.facts, undefined, index) }));
  const sections = tooltip.factSections?.map((section) => ({
    ...section,
    facts: effectRows(section.facts, section.label)
  }));
  return (
    wikiTooltipAttributes(trait.name, description, trait.name, facts, tabs, sections) + rechargeAttributes(cooldowns)
  );
}

let refreshTooltip: (() => void) | undefined;
const silentFocusTargets = new WeakSet<HTMLElement>();

/** Restore an editing position after a rerender without reopening its inspection card. */
export function restoreFocusWithoutTooltip(element: HTMLElement): void {
  silentFocusTargets.add(element);
  try {
    element.focus({ preventScroll: true });
  } finally {
    silentFocusTargets.delete(element);
  }
}

/** Share one interactive overlay across rerenders, with time to move from an icon onto its wiki link. */
export function bindWikiTooltips(): void {
  if (refreshTooltip) {
    refreshTooltip();
    return;
  }

  const panel = document.createElement('div');
  panel.id = 'wiki-tooltip';
  panel.className = 'wiki-tooltip';
  panel.hidden = true;
  panel.popover = 'manual';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'wiki-tooltip-name');
  panel.innerHTML = `<div class="wiki-tooltip-heading"><img class="wiki-tooltip-item-icon" alt="" hidden><strong id="wiki-tooltip-name"></strong><span class="wiki-tooltip-costs"><span class="wiki-tooltip-resource"></span><span class="wiki-tooltip-recharge"></span></span></div>
    <div class="wiki-tooltip-notice" hidden></div>
    <div id="wiki-tooltip-description" class="wiki-tooltip-description"></div>
    <div class="wiki-tooltip-effects"></div>
    <div class="wiki-tooltip-upgrades"></div>
    <section class="wiki-tooltip-details" aria-labelledby="wiki-tooltip-details-title" hidden>
      <h3 id="wiki-tooltip-details-title"></h3>
      <dl></dl>
    </section>
    <a target="_blank" rel="noopener noreferrer" aria-label="Open on wiki (opens in a new tab)">Open on wiki <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 12 12 4M4 4h8v8" /></svg></a>`;
  document.body.append(panel);
  const heading = panel.querySelector('strong')!;
  const description = panel.querySelector<HTMLElement>('.wiki-tooltip-description')!;
  const link = panel.querySelector('a')!;
  const recharge = panel.querySelector<HTMLElement>('.wiki-tooltip-recharge')!;
  const resource = panel.querySelector<HTMLElement>('.wiki-tooltip-resource')!;
  const effects = panel.querySelector<HTMLElement>('.wiki-tooltip-effects')!;
  const itemIcon = panel.querySelector<HTMLImageElement>('.wiki-tooltip-item-icon')!;
  const upgrades = panel.querySelector<HTMLElement>('.wiki-tooltip-upgrades')!;
  const details = panel.querySelector<HTMLElement>('.wiki-tooltip-details')!;
  const notice = panel.querySelector<HTMLElement>('.wiki-tooltip-notice')!;
  let trigger: HTMLElement | null = null;
  let returnFocus: HTMLElement | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let pointerInteraction = false;
  let timers: HeadingTimer[] = [];

  const cancelClose = () => clearTimeout(closeTimer);

  const close = () => {
    clearTimeout(openTimer);
    cancelClose();
    trigger?.removeAttribute('aria-describedby');
    trigger = null;
    returnFocus = null;

    if (panel.matches(':popover-open')) panel.hidePopover();

    panel.hidden = true;
  };

  // Give the pointer time to cross to the card. Entering the trigger or card cancels dismissal.
  const scheduleClose = () => {
    cancelClose();
    closeTimer = setTimeout(() => {
      if (!trigger?.matches(':hover') && !panel.matches(':hover') && !panel.contains(document.activeElement)) close();
    }, 500);
  };

  // Reposition after changing tabs because alternative payloads can have different heights.
  const position = () => {
    if (!trigger) return;

    panel.style.removeProperty('max-height');
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    // All searchable pickers share this boundary, keeping skill, gear, and optimizer choices reachable.
    const menu = trigger.closest('.searchable-dropdown')?.getBoundingClientRect();

    if (menu) {
      if (menu.right + 6 + width <= window.innerWidth - 8 || menu.left - 6 - width >= 8) {
        panel.style.left = `${menu.right + 6 + width <= window.innerWidth - 8 ? menu.right + 6 : menu.left - 6 - width}px`;
        panel.style.top = `${Math.max(8, Math.min(rect.top, window.innerHeight - height - 8))}px`;
      } else {
        // Narrow viewports keep the card outside the menu and scroll its contents when vertical space is limited.
        const above = Math.max(0, menu.top - 14);
        const below = Math.max(0, window.innerHeight - menu.bottom - 14);
        panel.style.maxHeight = `${Math.max(above, below)}px`;
        panel.style.left = `${Math.max(8, Math.min(menu.left, window.innerWidth - width - 8))}px`;
        panel.style.top = `${below >= above ? menu.bottom + 6 : menu.top - 6 - panel.offsetHeight}px`;
      }

      return;
    }

    // Tall F-key cards scroll on the roomier side instead of covering their own hover trigger.
    const above = Math.max(0, rect.top - 14);
    const below = Math.max(0, window.innerHeight - rect.bottom - 14);
    const placeBelow = height <= below || (height > above && below >= above);
    panel.style.maxHeight = `${placeBelow ? below : above}px`;
    panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    panel.style.top = `${placeBelow ? rect.bottom + 6 : rect.top - panel.offsetHeight - 6}px`;
  };

  // Show the active tab's timers beside shared timers. Visible labels distinguish multiple triggers on touchscreens.
  const renderTimers = (activeTab: number) => {
    const visible = timers.filter((timer) => timer.tab == null || timer.tab === activeTab);
    recharge.innerHTML = visible
      .map(
        ({ name, seconds, label }) =>
          `<span role="img" aria-label="${esc(name)}: ${esc(seconds)} seconds" title="${esc(name)}">${label ? `<span class="wiki-tooltip-timer-label">${esc(label)}</span> ` : ''}<span class="wiki-tooltip-timer-value">${esc(seconds)} <img src="${esc(MODIFIER_EFFECT_ICONS.Recharge)}" alt=""></span></span>`
      )
      .join('');
    recharge.hidden = !visible.length;
  };

  // Tabs expose one alternative at a time and keep only the selected tab in the keyboard tab order.
  const selectTab = (selected: HTMLButtonElement) => {
    const tabs = [...effects.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')!)!.hidden = !active;
    }

    renderTimers(tabs.indexOf(selected));
    position();
  };

  effects.addEventListener('click', (event) => {
    const tab = (event.target as Element).closest<HTMLButtonElement>('[role="tab"]');

    if (tab) selectTab(tab);
  });
  effects.addEventListener('keydown', (event) => {
    const tabs = [...effects.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const index = tabs.indexOf(event.target as HTMLButtonElement);

    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;

    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    selectTab(tabs[next]);
    tabs[next].focus();
  });

  // Common and alternative facts share identical escaping, icons, and application counts.
  const renderFacts = (facts: readonly TooltipFact[], stackDetails = false) =>
    facts
      .map(({ name, detail, applications = 1, stacks, icon: factIcon, prefix }) => {
        const icon = factIcon || tooltipFactIcon(name);
        // Icon badges replace stack prose while retaining an accessible count for screen readers.
        const badge = stacks == null ? '' : `<span class="wiki-tooltip-fact-stacks">${esc(stacks)}</span>`;
        const iconLabel =
          stacks == null
            ? 'aria-hidden="true"'
            : `role="img" aria-label="${esc(`${stacks} stack${stacks === 1 ? '' : 's'} of ${name}`)}"`;
        return `<div class="wiki-tooltip-fact">${prefix ? `<span class="wiki-tooltip-fact-icon"><img src="${esc(prefix.icon)}" alt="${esc(prefix.name)}"></span>` : ''}<span class="wiki-tooltip-fact-icon" ${iconLabel}>${icon ? `<img src="${esc(icon)}" alt="">` : '✦'}${badge}</span><span>${prefix ? `<span class="wiki-tooltip-fact-source">${esc(prefix.name)}</span>` : ''}${esc(name)}${detail ? (stackDetails ? `<span class="wiki-tooltip-upgrade-detail">${esc(String(detail ?? ''))}</span>` : `: ${esc(String(detail ?? ''))}`) : ''}${applications > 1 ? ` × ${applications} applications` : ''}</span></div>`;
      })
      .join('');

  const show = (element: HTMLElement) => {
    cancelClose();

    if (trigger === element) return;

    close();
    trigger = element;
    heading.textContent = element.dataset.wikiName || '';
    // Gear shares the interactive card, with artwork and upgrades separate from base attributes.
    panel.classList.toggle('wiki-tooltip-equipment', element.dataset.wikiEquipment === 'true');
    itemIcon.hidden = !element.dataset.wikiIcon;

    if (element.dataset.wikiIcon) itemIcon.src = element.dataset.wikiIcon;
    else itemIcon.removeAttribute('src');

    const upgradeFacts: TooltipFact[] = JSON.parse(element.dataset.wikiUpgrades || '[]');
    upgrades.hidden = !upgradeFacts.length;
    upgrades.innerHTML = renderFacts(upgradeFacts, true);
    description.innerHTML = esc(element.dataset.wikiDescription || '').replace(
      /(Signet (?:Passive|Active):)/g,
      '<span class="wiki-tooltip-highlight">$1</span>'
    );
    description.hidden = !description.textContent;
    // Keep labeled cast details below the skill effects, and clear them when inspecting another kind of item.
    notice.textContent = element.dataset.wikiNotice || '';
    notice.hidden = !notice.textContent;
    const detailLines = (element.dataset.wikiDetails || '').split('\n').filter(Boolean);
    details.hidden = !detailLines.length;
    details.querySelector('h3')!.textContent = element.dataset.wikiDetailsTitle || '';
    details.querySelector('dl')!.innerHTML = detailLines
      .map((line) => {
        const separator = line.indexOf(':');
        // Separate rotation counts from timing while keeping both in the same compact details panel.
        const startsRotationCounts =
          element.dataset.wikiDetailsTitle === 'Rotation details' && line.slice(0, separator) === 'Skill use';
        return separator < 0
          ? `<div class="wiki-tooltip-details-note"><dt>Note</dt><dd>${esc(line)}</dd></div>`
          : `<div${startsRotationCounts ? ' class="wiki-tooltip-details-divider"' : ''}><dt>${esc(line.slice(0, separator))}</dt><dd>${esc(line.slice(separator + 1).trim())}</dd></div>`;
      })
      .join('');
    // Pair each cost with its resource glyph while retaining the full accessible label.
    const resourceLabel = element.dataset.wikiResourceLabel || '';
    const resourceIcon = MODIFIER_EFFECT_ICONS[resourceLabel === 'Initiative cost' ? 'Initiative' : 'Energy cost'];
    resource.title = resourceLabel;
    resource.innerHTML = element.dataset.wikiResource
      ? `${resourceLabel.startsWith('Base') ? 'Base ' : ''}${esc(element.dataset.wikiResource)} <img src="${esc(resourceIcon)}" alt="">`
      : '';
    resource.setAttribute('aria-label', `${resourceLabel}: ${element.dataset.wikiResource || 0}`);
    resource.hidden = !element.dataset.wikiResource;
    timers = JSON.parse(element.dataset.wikiRecharges || '[]');
    renderTimers(0);
    const facts: TooltipFact[] = JSON.parse(element.dataset.wikiEffects || '[]');
    const factTabs: NonNullable<SimulationTooltip['factTabs']> = JSON.parse(element.dataset.wikiEffectTabs || '[]');
    const factSections: NonNullable<SimulationTooltip['factSections']> = JSON.parse(
      element.dataset.wikiEffectSections || '[]'
    );
    const visibleSections = factSections.filter((section) => section.description || section.facts.length);
    effects.hidden = !facts.length && !factTabs.length && !visibleSections.length;
    // Named sections provide the hierarchy without an extra heading above the ordinary effect rows.
    effects.innerHTML = `${facts.length && !factTabs.length && !factSections.length && !element.dataset.wikiEquipment ? '<div class="wiki-tooltip-effects-label">Base effects</div>' : ''}${renderFacts(facts)}${
      factTabs.length
        ? `
      <div class="wiki-tooltip-tabs" role="tablist" aria-label="Skill effects">${factTabs.map((tab, index) => `<button type="button" role="tab" id="wiki-tooltip-tab-${index}" aria-controls="wiki-tooltip-tabpanel-${index}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${esc(tab.label)}</button>`).join('')}</div>
      ${factTabs.map((tab, index) => `<div role="tabpanel" id="wiki-tooltip-tabpanel-${index}" aria-labelledby="wiki-tooltip-tab-${index}" tabindex="0"${index ? ' hidden' : ''}>${renderFacts(tab.facts)}</div>`).join('')}`
        : ''
    }`;
    // Persistent sections separate conditional bonuses without hiding their trigger or facts behind a tab.
    effects.innerHTML += visibleSections
      .map(
        (section, index) =>
          `<section class="wiki-tooltip-effect-section" aria-labelledby="wiki-tooltip-section-${index}"><h3 id="wiki-tooltip-section-${index}">${esc(section.label)}</h3>${section.description ? `<p>${esc(section.description)}</p>` : ''}${renderFacts(section.facts)}</section>`
      )
      .join('');
    link.href = `https://wiki.guildwars2.com/wiki/${encodeURIComponent((element.dataset.wikiPage || heading.textContent).replaceAll(' ', '_'))}`;
    element.setAttribute('aria-describedby', description.id);
    // A manual popover stays above equipment menus; a modal's contents must own it to remain interactive.
    (element.closest('dialog') || document.body).append(panel);
    panel.hidden = false;
    panel.showPopover();
    // Position in the viewport so clipped trait rows and narrow embeds still expose the entire card.
    position();
  };

  const findTrigger = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>('[data-wiki-name]') : null;

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;

    const element = findTrigger(event.target);

    if (element) cancelClose();

    if (element && element !== trigger) {
      clearTimeout(openTimer);
      // Delay the first inspection, then follow adjacent choices immediately while browsing the same menu.
      const menu = element.closest('.searchable-dropdown');

      if (menu && trigger && menu.contains(trigger)) {
        show(element);
        return;
      }

      // Crossing another palette icon must not dismiss the card before the user can reach its tabs.
      const palette = element.closest('.rotation-palette');

      if (!trigger || !palette?.contains(trigger)) close();

      openTimer = setTimeout(
        () => {
          if (element.isConnected && element.matches(':hover')) show(element);
        },
        Number(element.dataset.wikiDelay || 220)
      );
    }
  });
  document.addEventListener('pointerout', (event) => {
    const element = findTrigger(event.target);

    if (element && !element.contains(event.relatedTarget as Node | null)) {
      clearTimeout(openTimer);

      if (trigger) scheduleClose();
    }
  });
  document.addEventListener('focusin', (event) => {
    const element = findTrigger(event.target);

    if (element && !pointerInteraction && !silentFocusTargets.has(event.target as HTMLElement)) {
      // Native picker transitions restore focus synchronously; open only after that popover operation finishes.
      clearTimeout(openTimer);
      openTimer = setTimeout(
        () => {
          if (element.isConnected && element.contains(document.activeElement)) show(element);
        },
        Number(element.dataset.wikiDelay || 0)
      );
    } else if (!panel.contains(event.target as Node)) close();
  });
  document.addEventListener('focusout', (event) => {
    if (findTrigger(event.target) === trigger || panel.contains(event.target as Node)) scheduleClose();
  });
  panel.addEventListener('pointerenter', () => {
    clearTimeout(openTimer);
    cancelClose();
  });
  panel.addEventListener('pointerleave', scheduleClose);
  // Rotation controls skip inspection links; Alt+Down explicitly enters a palette or timeline card.
  document.addEventListener(
    'keydown',
    (event) => {
      pointerInteraction = event.key === 'Escape';
      const focused = findTrigger(document.activeElement);

      if (event.key === 'Escape') {
        if (panel.contains(document.activeElement)) (returnFocus || trigger)?.focus();

        close();
      } else if (
        focused &&
        ((event.key === 'ArrowDown' && event.altKey && !event.ctrlKey && !event.metaKey) ||
          (event.key === 'Tab' && !event.shiftKey && !focused.matches('.pal-skill, .pal-control, .rot-skill')))
      ) {
        event.preventDefault();
        event.stopPropagation();
        const source = document.activeElement as HTMLElement;
        show(focused);
        returnFocus = source;
        (effects.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') || link).focus();
      } else if (
        trigger &&
        event.key === 'Tab' &&
        event.shiftKey &&
        effects.querySelector('[role="tab"][aria-selected="true"]') === document.activeElement
      ) {
        event.preventDefault();
        (returnFocus || trigger).focus();
        close();
      } else if (
        trigger &&
        event.key === 'Tab' &&
        document.activeElement === link &&
        (!event.shiftKey || !effects.querySelector('[role="tab"]'))
      ) {
        if (event.shiftKey) event.preventDefault();

        (returnFocus || trigger).focus();
        close();
      } else if (focused?.matches('.pal-skill, .pal-control, .rot-skill') && event.key === 'Tab') {
        close();
      } else if (focused?.dataset.wikiDelay && ['Enter', ' '].includes(event.key)) {
        close();
      }
    },
    true
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      pointerInteraction = true;

      if (!panel.contains(event.target as Node)) close();
    },
    true
  );
  document.addEventListener('dragstart', close, true);
  document.addEventListener(
    'scroll',
    (event) => {
      if (trigger && !panel.contains(event.target as Node)) close();
    },
    true
  );
  window.addEventListener('resize', close);
  refreshTooltip = () => {
    if (trigger && !trigger.isConnected) close();
  };

  new MutationObserver(refreshTooltip).observe(document.body, { childList: true, subtree: true });
}
