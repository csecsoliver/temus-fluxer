// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::templates::pages::instance_config::{ConfigForm, entry_count_hint};
use crate::{
    api::types::{
        TYPING_INDICATOR_PRESETS_MAX_COUNT, TYPING_INDICATOR_TEXT_MAX_LENGTH,
        TypingIndicatorsConfigResponse,
    },
    templates::components::{
        badge::{BadgeVariant, badge},
        form::{Checkbox, form_actions, submit_button, textarea_input},
        section_card::section_card_with_description,
    },
};
use maud::{Markup, html};

pub(super) fn typing_indicators_section(
    base: &str,
    config_form: ConfigForm<'_>,
    typing_indicators: &TypingIndicatorsConfigResponse,
) -> Markup {
    let presets_text = typing_indicators.presets.join("\n");
    let mode_badge = if typing_indicators.allow_custom_text {
        ("Presets + custom text", BadgeVariant::Info)
    } else {
        ("Presets only", BadgeVariant::Default)
    };
    let count_badge = format!("{} presets", typing_indicators.presets.len());

    section_card_with_description(
        "Typing indicators",
        "Manage the premade typing indicator phrases users can pick from in Chat Settings, \
         and optionally allow freeform custom typing text.",
        html! {
            div class="space-y-6" {
                div class="flex flex-wrap items-center gap-2" {
                    (badge(mode_badge.0, mode_badge.1))
                    (badge(&count_badge, BadgeVariant::Default))
                }
                form method="post" action={(base) "/instance-config?action=update_typing_indicators"} {
                    (config_form.fields())
                    div class="space-y-4" {
                        (textarea_input(
                            "typing_indicator_presets",
                            "Premade typing indicator phrases (one per line)",
                            "is meowing...\nis barking...\nis yapping...\nis babbling...",
                            &presets_text,
                            10,
                            false,
                        ))
                        p class="text-xs text-neutral-500" {
                            "Each line is shown after a user's display name (for example, \"Alice is meowing...\"). "
                            "Single-line visible text, up to " (TYPING_INDICATOR_TEXT_MAX_LENGTH) " characters per phrase. "
                            "Duplicates and blank lines are removed automatically."
                        }
                        (entry_count_hint(
                            typing_indicators.presets.len(),
                            TYPING_INDICATOR_PRESETS_MAX_COUNT,
                        ))
                        (Checkbox {
                            name: "typing_indicator_allow_custom_text",
                            value: "1",
                            label: "Allow custom freeform typing indicator text",
                            checked: typing_indicators.allow_custom_text,
                            enabled: true,
                        }.render())
                        p class="text-xs text-neutral-500" {
                            "Off by default. When off, users can only pick from the premade list above. "
                            "When on, users with message-send access (and not on slowmode cooldown) may also enter their own phrase."
                        }
                        (form_actions(html! {
                            (submit_button("Save typing indicators"))
                        }))
                    }
                }
                form method="post" action={(base) "/instance-config?action=reset_typing_indicator_presets"} {
                    (config_form.fields())
                    div class="flex items-center justify-between gap-4 border-t border-neutral-200 pt-4" {
                        p class="text-xs text-neutral-500" {
                            "Restore the built-in default preset list (meowing, barking, yapping, babbling, etc.)."
                        }
                        button
                            type="submit"
                            class="inline-flex items-center justify-center rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
                        {
                            "Reset presets to defaults"
                        }
                    }
                }
            }
        },
    )
}
