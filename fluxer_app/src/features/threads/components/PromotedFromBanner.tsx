// SPDX-License-Identifier: AGPL-3.0-or-later

import {ChannelIcon} from '@app/features/channel/components/ChannelIcon';
import welcomeStyles from '@app/features/channel/components/ChannelWelcomeSection.module.css';
import type {Channel} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import {isolateBidi} from '@app/features/i18n/utils/BidiIsolate';
import * as NavigationCommands from '@app/features/navigation/commands/NavigationCommands';
import Permission from '@app/features/permissions/state/Permission';
import * as ThreadCommands from '@app/features/threads/commands/ThreadCommands';
import styles from '@app/features/threads/components/PromotedFromBanner.module.css';
import {getVisiblePromotionLineage} from '@app/features/threads/utils/PromotedChannelLookup';
import * as D from '@app/features/threads/utils/ThreadMessageDescriptors';
import {Button} from '@app/features/ui/button/Button';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {CaretRightIcon} from '@app/features/ui/icons/DirectionalIcons';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import * as DateUtils from '@app/features/user/utils/DateFormatting';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {Trans, useLingui} from '@lingui/react/macro';
import {ArrowBendUpLeftIcon, ArrowSquareOutIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

/** Every promoted-from component forwards a caller-supplied `data-flx` locator onto its root element. */
type WithFlx<T> = T & {'data-flx'?: string};

interface CrumbProps {
	readonly channel: Channel;
	readonly onNavigate?: () => void;
	readonly className?: string;
}

interface SheetRowProps {
	readonly channel: Channel;
	readonly onNavigate?: () => void;
}

interface PromotionOrigin {
	/** The original parent channel, only when cached and visible to the viewer. */
	readonly parent: Channel | undefined;
	readonly parentMessageId: string | null;
	readonly threadName: string | null;
	readonly promotedAt: Date | null;
}

function resolveOrigin(channel: Channel): PromotionOrigin {
	const source = channel.threadPromotionSource;
	const candidate = source ? Channels.getChannel(source.parent_id) : undefined;
	const parent = candidate && Permission.can(Permissions.VIEW_CHANNEL, candidate) ? candidate : undefined;
	const promotedAt = channel.threadPromotion?.promoted_at ? new Date(channel.threadPromotion.promoted_at) : null;
	return {
		parent,
		parentMessageId: parent ? (source?.parent_message_id ?? null) : null,
		threadName: source?.thread_name ?? null,
		promotedAt: promotedAt && !Number.isNaN(promotedAt.getTime()) ? promotedAt : null,
	};
}

/**
 * Loads `thread_promotion_source` (only served on the authenticated single-channel read) the first time a promoted
 * channel without it is shown. The server omits the source when the viewer cannot see the original parent, in which
 * case the banner keeps its neutral "Promoted from a thread" fallback.
 */
function usePromotionSource(channel: Channel): void {
	const source = channel.threadPromotionSource;
	const parent = source ? Channels.getChannel(source.parent_id) : undefined;
	const missingLineage =
		source != null &&
		source.lineage == null &&
		parent?.isPromotedThread() === true &&
		parent.threadPromotionSource == null;
	const needsSource = channel.isPromotedThread() && (source == null || missingLineage);
	useEffect(() => {
		if (needsSource) void ThreadCommands.fetchPromotionSource(channel);
	}, [needsSource, channel]);
}

function openChannel(channel: Channel, messageId?: string | null): void {
	NavigationCommands.selectChannel(channel.guildId, channel.id, messageId ?? undefined);
}

const PromotionLineage = observer(({channel, 'data-flx': dataFlx}: WithFlx<{channel: Channel}>) => {
	const {i18n} = useLingui();
	const lineage = getVisiblePromotionLineage(channel);
	if (lineage.length < 2) return null;
	return (
		<ol
			className={styles.lineage}
			aria-label={i18n._(D.PROMOTION_LINEAGE_DESCRIPTOR)}
			data-flx={dataFlx ?? 'threads.promoted-from-banner.lineage'}
		>
			{lineage.map((segment) => {
				const target = segment.available ? Channels.getChannel(segment.channelId) : undefined;
				const label = `#${target?.name ?? segment.name ?? ''}`;
				return (
					<li
						key={segment.channelId}
						className={styles.lineageItem}
						data-flx="threads.promoted-from-banner.lineage-item"
					>
						{target ? (
							<button
								type="button"
								className={styles.link}
								onClick={() => openChannel(target)}
								data-flx="threads.promoted-from-banner.lineage-link"
							>
								{label}
							</button>
						) : (
							<span data-flx="threads.promoted-from-banner.lineage-name">{label}</span>
						)}
						<CaretRightIcon
							className={styles.lineageSeparator}
							weight="bold"
							data-flx="threads.promoted-from-banner.lineage-separator"
						/>
					</li>
				);
			})}
			<li
				className={clsx(styles.lineageItem, styles.lineageCurrent)}
				aria-current="page"
				data-flx="threads.promoted-from-banner.lineage-current"
			>
				{`#${channel.name ?? ''}`}
			</li>
		</ol>
	);
});

export const PromotedFromOriginCard = observer(({channel, 'data-flx': dataFlx}: WithFlx<{channel: Channel}>) => {
	const {i18n} = useLingui();
	usePromotionSource(channel);
	const origin = resolveOrigin(channel);
	const parentLabel = origin.parent ? isolateBidi(`#${origin.parent.name ?? ''}`) : null;
	return (
		<section className={styles.card} data-flx={dataFlx ?? 'threads.promoted-from-banner.card'}>
			<p className={styles.title} data-flx="threads.promoted-from-banner.title">
				<ArrowBendUpLeftIcon
					weight="bold"
					className={styles.titleIcon}
					aria-hidden
					data-flx="threads.promoted-from-banner.title-icon"
				/>
				<span data-flx="threads.promoted-from-banner.title-text">
					{parentLabel
						? i18n._(D.PROMOTED_FROM_DESCRIPTOR, {parent: parentLabel})
						: i18n._(D.PROMOTED_FROM_THREAD_DESCRIPTOR)}
				</span>
			</p>
			{origin.parent && (
				<PromotionLineage channel={channel} data-flx="threads.promoted-from-banner.promotion-lineage" />
			)}
			{origin.threadName && (
				<p className={styles.detail} data-flx="threads.promoted-from-banner.thread-name">
					{i18n._(D.PROMOTED_FROM_THREAD_NAME_DESCRIPTOR, {threadName: isolateBidi(origin.threadName)})}
				</p>
			)}
			{origin.promotedAt && (
				<p className={styles.detail} data-flx="threads.promoted-from-banner.promoted-at">
					{i18n._(D.PROMOTED_ON_DESCRIPTOR, {date: DateUtils.getFormattedShortDate(origin.promotedAt)})}
				</p>
			)}
			{origin.parent && parentLabel && (
				<div className={styles.actions} data-flx="threads.promoted-from-banner.actions">
					{origin.parentMessageId && (
						<Button
							small
							fitContent
							variant="secondary"
							onClick={() => origin.parent && openChannel(origin.parent, origin.parentMessageId)}
							data-flx="threads.promoted-from-banner.button.view-original"
						>
							{i18n._(D.VIEW_ORIGINAL_MESSAGE_DESCRIPTOR)}
						</Button>
					)}
					<Button
						small
						fitContent
						variant="secondary"
						onClick={() => origin.parent && openChannel(origin.parent)}
						data-flx="threads.promoted-from-banner.button.open-parent"
					>
						{i18n._(D.OPEN_PARENT_CHANNEL_DESCRIPTOR, {parent: parentLabel})}
					</Button>
				</div>
			)}
		</section>
	);
});

/** Top-of-timeline welcome section for a channel that used to be a thread. */
export const PromotedChannelWelcomeSection = observer(({channel, 'data-flx': dataFlx}: WithFlx<{channel: Channel}>) => {
	const channelDisplayName = `#${channel.name ?? ''}`;
	return (
		<div className={welcomeStyles.container} data-flx={dataFlx ?? 'threads.promoted-channel-welcome-section.container'}>
			<div
				className={clsx('pointer-events-none', welcomeStyles.channelIcon)}
				data-flx="threads.promoted-channel-welcome-section.icon"
			>
				<ChannelIcon
					channel={channel}
					className={welcomeStyles.iconSize}
					data-flx="threads.promoted-channel-welcome-section.channel-icon"
				/>
			</div>
			<h1 className={welcomeStyles.heading} data-flx="threads.promoted-channel-welcome-section.heading">
				<Trans>Welcome to {channelDisplayName}</Trans>
			</h1>
			<PromotedFromOriginCard channel={channel} data-flx="threads.promoted-channel-welcome-section.origin-card" />
		</div>
	);
});

/** Slim "from #parent" chip for the channel header and the mobile channel details sheet. */
export const PromotedFromCrumb = observer(
	({channel, onNavigate, className, 'data-flx': dataFlx}: WithFlx<CrumbProps>) => {
		const {i18n} = useLingui();
		usePromotionSource(channel);
		if (!channel.isPromotedThread()) return null;
		const origin = resolveOrigin(channel);
		const lineage = origin.parent ? getVisiblePromotionLineage(channel) : [];
		const tooltip =
			lineage.length > 0 ? [...lineage.map((s) => `#${s.name ?? ''}`), `#${channel.name ?? ''}`].join(' › ') : '';
		const label = origin.parent
			? i18n._(D.PROMOTED_FROM_CRUMB_DESCRIPTOR, {parent: isolateBidi(`#${origin.parent.name ?? ''}`)})
			: i18n._(D.PROMOTED_FROM_THREAD_DESCRIPTOR);
		const parent = origin.parent;
		return (
			<Tooltip text={tooltip} data-flx="threads.promoted-from-crumb.tooltip">
				<FocusRing offset={-2} data-flx="threads.promoted-from-crumb.focus-ring">
					<button
						type="button"
						className={clsx(styles.crumb, className)}
						disabled={!parent}
						onClick={() => {
							if (!parent) return;
							onNavigate?.();
							openChannel(parent, origin.parentMessageId);
						}}
						data-flx={dataFlx ?? 'threads.promoted-from-crumb.crumb.open-parent'}
					>
						{parent ? (
							<ArrowBendUpLeftIcon
								weight="bold"
								className={styles.crumbIcon}
								aria-hidden
								data-flx="threads.promoted-from-crumb.icon"
							/>
						) : (
							<ArrowSquareOutIcon
								weight="bold"
								className={styles.crumbIcon}
								aria-hidden
								data-flx="threads.promoted-from-crumb.icon-fallback"
							/>
						)}
						<span className={styles.crumbName} data-flx="threads.promoted-from-crumb.name">
							{label}
						</span>
					</button>
				</FocusRing>
			</Tooltip>
		);
	},
);

export const PromotedFromSheetRow = observer(({channel, onNavigate, 'data-flx': dataFlx}: WithFlx<SheetRowProps>) => {
	if (!channel.isPromotedThread()) return null;
	return (
		<div className={styles.sheetRow} data-flx={dataFlx ?? 'threads.promoted-from-sheet-row.row'}>
			<PromotedFromCrumb channel={channel} onNavigate={onNavigate} data-flx="threads.promoted-from-sheet-row.crumb" />
		</div>
	);
});
