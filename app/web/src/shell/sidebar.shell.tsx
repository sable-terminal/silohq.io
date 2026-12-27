'use client';

// The sidebar: the organisation and cell at its head (switching organisation from there), spec
// 33.3's eleven areas in their fixed order, one entry each, and the collapse control at its foot.
// An area's sections are tabs along the top of its pages (areaTabs.shell.tsx), so the sidebar
// stays short. The areas sit in labelled categories (D302): Home and Ask, then Work, then Manage,
// each its own list named by its label. Collapsed, it shows the areas' icons with a rule between
// categories. An area the person may not use is not listed (ENG-780: a member met sixty refusals);
// Siloes is absent until the organisation switches Siloes on, and Developer for those without developer.use. Silo's wordmark keeps its dot,
// drawn in the sidebar's lighter violet so that it reads on the dark fill.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMemo } from 'react';
import { permissionOf, routeInfo } from '../api/client.api.ts';
import { BrandIcon, Wordmark } from '../components/brand.component.tsx';
import { Icon } from '../components/icon.component.tsx';
import { Menu, type MenuEntry } from '../components/menu.component.tsx';
import { Tooltip } from '../components/tooltip.component.tsx';
import { refusalWords, useHeldPermissions } from '../data/query.data.ts';
import { useStored } from '../hooks/storage.hook.ts';
import { AREA_GROUPS, AREAS } from '../navigation/areas.navigation.ts';
import { useOrganisationLogo } from '../hooks/organisationLogo.hook.ts';
import { areaOf } from '../navigation/places.navigation.ts';
import type { Area, Place } from '../navigation/types.navigation.ts';
import { useWorkspace } from './context.shell.tsx';
import { useListedPlace } from './listed.shell.ts';
import styles from './sidebar.shell.module.css';

/**
 * Why a section cannot be used, in words (ENG-780): none of the permissions its reads need is held anywhere. Such a section
 * is not listed; reached directly, its page says this once.
 */
export function useSectionGate(): (place: Place) => string | undefined {
  const { index, superAdmins, known } = useHeldPermissions();
  return useMemo(() => (place: Place) => {
    if (!known) return undefined;
    const reads = place.routes.filter((r) => routeInfo(r).method === 'GET');
    const gated = (reads.length > 0 ? reads : place.routes).map(permissionOf).filter((p): p is string => p !== undefined);
    if (gated.length === 0 || gated.length < (reads.length > 0 ? reads : place.routes).length) return undefined;
    if (gated.some((p) => index.get(p)?.held !== false)) return undefined;
    return refusalWords(index.get(gated[0]!), superAdmins);
  }, [index, superAdmins, known]);
}

export function Sidebar({ mobileOpen, onNavigate }: { mobileOpen: boolean; onNavigate: () => void }) {
  const workspace = useWorkspace();
  const pathname = usePathname();
  const collapsed = workspace.preferences.railCollapsed && !mobileOpen;
  const current = areaOf(pathname);
  const rail = new Map(workspace.rail.map((r) => [r.item, r]));
  const listed = useListedPlace();
  // Developer is listed only for holders of developer.use (D-45 a).
  // An area the person may not use is not listed (ENG-780), as Developer is not for those without developer.use.
  const areas = AREAS.filter((area) => (area.needsSiloes !== true || rail.has('siloes')) && listed(area)
    && !(rail.get(area.id as never)?.available === false && rail.get(area.id as never)?.needs !== null));
  // Manage Silo folds away (the production UI, 3 Dec): the machinery is one click off for those who need it.
  const [manageShown, setManageShown] = useStored<boolean>('silo.sidebar.manage', true);

  return (
    <nav className={[styles.sidebar, collapsed ? styles.collapsed : '', mobileOpen ? styles.mobileOpen : ''].join(' ')} aria-label="Main">
      <Link href="/" className={styles.brand} aria-label="Silo" onClick={onNavigate}>
        {collapsed ? <BrandIcon className={styles.brandIcon} /> : <Wordmark className={styles.wordmark} />}
      </Link>
      <OrganisationSwitcher collapsed={collapsed} />
      <div className={styles.areas}>
        {AREA_GROUPS.map((group) => {
          const members = areas.filter((area) => group.areas.includes(area.id));
          if (members.length === 0) return null;
          const labelId = `sidebar-group-${group.id}`;
          const folds = group.id === 'platform' && !collapsed;
          const folded = folds && !manageShown && !members.some((a) => a.id === current?.id);
          return (
            <div key={group.id} className={styles.group}>
              {group.label !== undefined && folds ? (
                <button type="button" id={labelId} className={[styles.groupLabel, styles.groupToggle].join(' ')} aria-expanded={!folded}
                  onClick={() => setManageShown(folded)}>
                  {group.label}<Icon name={folded ? 'chevronRight' : 'chevronDown'} size={12} />
                </button>
              ) : group.label !== undefined
                ? <span id={labelId} className={collapsed ? 'visually-hidden' : styles.groupLabel}>{group.label}</span> : null}
              {folded ? null : <ul className={styles.list} aria-labelledby={group.label !== undefined ? labelId : undefined}>
                {members.map((area) => {
                  const item = rail.get(area.id as never);
                  const needs = item !== undefined && !item.available && item.needs !== null
                    ? `Your role does not include ${area.label}. An administrator can add it to your role.` : undefined;
                  const active = area.id === current?.id;
                  if (collapsed) return <CollapsedArea key={area.id} area={area} active={active} needs={needs} />;
                  return (
                    <li key={area.id} className={styles.area}>
                      <div className={[styles.areaRow, active ? styles.activeArea : ''].join(' ')}>
                        {needs !== undefined ? (
                          <Tooltip content={needs} side="right">
                            <span className={styles.areaLink} aria-disabled="true" tabIndex={0} aria-describedby={`needs-${area.id}`}>
                              <Icon name={area.icon} size={18} />
                              <span className={styles.areaLabel}>{area.label}</span>
                              <span id={`needs-${area.id}`} className="visually-hidden">{needs}</span>
                            </span>
                          </Tooltip>
                        ) : (
                          <Link href={area.href as never} className={styles.areaLink} aria-current={active ? 'page' : undefined} title={area.tip} onClick={onNavigate}>
                            <Icon name={area.icon} size={18} />
                            <span className={styles.areaLabel}>{area.label}</span>
                          </Link>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>}
            </div>
          );
        })}
      </div>
      <div className={styles.foot}>
        <button type="button" className={styles.collapse} onClick={() => workspace.setPreferences({ railCollapsed: !workspace.preferences.railCollapsed })}
          aria-label={collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'} aria-keyshortcuts="Control+B Meta+B" title={collapsed ? 'Expand the sidebar (Ctrl B)' : 'Collapse the sidebar (Ctrl B)'}>
          <Icon name={collapsed ? 'sidebarExpand' : 'sidebarCollapse'} size={18} />
          {collapsed ? null : <span>Collapse</span>}
        </button>
      </div>
    </nav>
  );
}

function CollapsedArea({ area, active, needs }: { area: Area; active: boolean; needs: string | undefined }) {
  if (needs !== undefined) {
    return (
      <li className={styles.area}>
        <Tooltip content={`${area.label}: ${needs}`} side="right">
          <span className={[styles.iconLink, active ? styles.activeArea : ''].join(' ')} aria-disabled="true" tabIndex={0} aria-label={`${area.label}: ${needs}`}>
            <Icon name={area.icon} size={18} />
          </span>
        </Tooltip>
      </li>
    );
  }
  return (
    <li className={styles.area}>
      <Tooltip content={area.label} side="right">
        <Link href={area.href as never} className={[styles.iconLink, active ? styles.activeArea : ''].join(' ')} aria-label={area.label} aria-current={active ? 'page' : undefined}>
          <Icon name={area.icon} size={18} />
        </Link>
      </Tooltip>
    </li>
  );
}

function OrganisationSwitcher({ collapsed }: { collapsed: boolean }) {
  const workspace = useWorkspace();
  const current = workspace.memberships.find((m) => m.current);
  const others = workspace.memberships.filter((m) => !m.current && m.status === 'active');
  const name = current?.organisationName ?? 'Your organisation';
  const cell = workspace.residency?.location;
  // ENG-770: where it is hosted, in words (the city); the cell's full name stays in the tooltip and the help centre.
  const hosted = cell === undefined ? undefined : `Hosted in ${cell.split(',')[0]!.trim()}`;
  const logo = useOrganisationLogo();
  const items: MenuEntry[] = [
    { group: 'Organisations' },
    { label: name, description: hosted, checked: true },
    ...others.map((m): MenuEntry => ({ label: m.organisationName, checked: false, onSelect: () => void workspace.switchOrganisation(m.organisationId) })),
    { separator: true },
    { label: 'All organisations', icon: 'building', href: '/account/organisations/' },
  ];
  return (
    <div className={styles.head}>
      <Menu label="Switch organisation" items={items} side={collapsed ? 'right' : 'bottom'} align="start" renderTrigger={(props) => (
        <button type="button" {...props} className={styles.org} aria-label={`${name}${cell === undefined ? '' : `, cell ${cell}`}. Switch organisation`}>
          {logo.url !== undefined
            ? <img src={logo.url} alt="" className={styles.orgLogo} />
            : <span className={styles.orgMark} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>}
          {collapsed ? null : (
            <>
              <span className={styles.orgText}>
                <span className={styles.orgName}>{name}</span>
                {hosted !== undefined ? <span className={styles.orgCell} title={cell}>{hosted}</span> : null}
              </span>
              <Icon name="chevronDown" size={14} />
            </>
          )}
        </button>
      )} />
    </div>
  );
}
