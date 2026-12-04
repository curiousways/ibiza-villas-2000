/**
 * Villa enquiry panel — live pricing / availability gate grafted onto the
 * embedded Gravity Form (#33).
 *
 * GF owns submit / validation / notification / redirect. This script grafts on
 * the villa-specific behaviour the same way accommodation-enquiry.js grafts the
 * picker + phone — and re-binds on `gform_post_render` so everything survives
 * GF's AJAX re-render (validation errors):
 *
 *   - the single-field "When" date-range picker (self-contained VanillaCalendarPro
 *     binding, reusing the ibv-date-range-picker brand CSS) writing the YYYY-MM-DD
 *     range into the .ibv-drp-from / .ibv-drp-to date inputs;
 *   - live pricing from Steve's PMS (detail mode), painted into the [data-bob-*]
 *     targets in the GF HTML price field;
 *   - the submit gate (GF submit button disabled until dates + pax are filled)
 *     + the contact-field reveal (is-contact-pending); unavailable dates still
 *     show the form so the guest can enquire;
 *   - intl-tel-input phone with strict validation + E.164 normalisation before GF
 *     serialises.
 *
 * The shared date-range-picker.js (header/hero search) boots once on
 * DOMContentLoaded with no re-init API and must stay untouched, so the picker
 * binding is duplicated here (the accommodation pattern).
 *
 * Pricing response shape (per AGENTS.md):
 *   { success, count, query, villas: [ { eur_total_price, eur_base_rental,
 *     eur_adw_amount, eur_extra_cleaning, available, ... } ] }
 */
( function () {
	'use strict';

	var instanceCount = 0;
	var funnelSent = {
		dates_selected: false,
		price_shown: false,
		unavailable_shown: false,
	};

	/* ── Form-health beacon (same endpoint / sendBeacon as form-health.js) ─ */

	function formIdFromForm( form ) {
		if ( ! form || ! form.id ) {
			return 0;
		}
		var m = String( form.id ).match( /^gform_(\d+)$/ );
		return m ? parseInt( m[ 1 ], 10 ) : 0;
	}

	function phoneBlockedDetail( iti, phoneEl ) {
		var iso2 = '';
		try {
			var country = null;
			if ( iti && typeof iti.getSelectedCountry === 'function' ) {
				country = iti.getSelectedCountry();
			} else if ( iti && typeof iti.getSelectedCountryData === 'function' ) {
				country = iti.getSelectedCountryData();
			}
			iso2 = country && country.iso2 ? String( country.iso2 ).toLowerCase() : '';
		} catch ( e ) {}
		iso2 = iso2.replace( /[^a-z]/g, '' ).slice( 0, 2 );
		if ( iso2.length !== 2 ) {
			iso2 = 'xx';
		}
		var raw = phoneEl && typeof phoneEl.value === 'string' ? phoneEl.value : '';
		var count = raw.replace( /\D/g, '' ).length;
		if ( count === 0 ) {
			return iso2 + '|empty';
		}
		if ( count > 99 ) {
			count = 99;
		}
		return iso2 + '|' + String( count );
	}

	function sendFormHealthEvent( formId, event, detail ) {
		var config = window.ibvFormHealth;
		if ( ! config || ! config.endpoint ) {
			return;
		}
		formId = parseInt( formId, 10 ) || 0;
		if ( ! formId ) {
			return;
		}
		var allowed = config.formIds || [];
		var scoped = false;
		for ( var i = 0; i < allowed.length; i++ ) {
			if ( parseInt( allowed[ i ], 10 ) === formId ) {
				scoped = true;
				break;
			}
		}
		if ( ! scoped ) {
			return;
		}
		detail = String( detail || '' ).slice( 0, 255 );
		try {
			if ( navigator.sendBeacon ) {
				var params = new URLSearchParams();
				params.set( 'form_id', String( formId ) );
				params.set( 'event', event );
				params.set( 'detail', detail );
				if ( navigator.sendBeacon( config.endpoint, params ) ) {
					return;
				}
			}
		} catch ( e ) {}
		try {
			fetch( config.endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify( {
					form_id: formId,
					event: event,
					detail: detail,
				} ),
				keepalive: true,
				credentials: 'omit',
			} ).catch( function () {} );
		} catch ( e2 ) {}
	}

	function sendVillaFunnelOnce( form, event ) {
		if ( funnelSent[ event ] ) {
			return;
		}
		var formId = formIdFromForm( form );
		if ( formId !== 34 ) {
			return;
		}
		funnelSent[ event ] = true;
		sendFormHealthEvent( formId, event, '' );
	}

	/* ── Date helpers ───────────────────────────────────────────────── */

	function pad( n ) {
		return ( n < 10 ? '0' : '' ) + n;
	}

	function formatYMD( d ) {
		return d.getFullYear() + '-' + pad( d.getMonth() + 1 ) + '-' + pad( d.getDate() );
	}

	function todayYMD() {
		return formatYMD( new Date() );
	}

	function isValidYMD( s ) {
		return /^\d{4}-\d{2}-\d{2}$/.test( s || '' );
	}

	var MIN_STAY_NIGHTS = 2;

	function addDaysYMD( ymd, n ) {
		var d = new Date( ymd + 'T00:00:00' );
		d.setDate( d.getDate() + n );
		return formatYMD( d );
	}

	function nightsBetween( fromYMD, toYMD ) {
		var from = new Date( fromYMD + 'T00:00:00' );
		var to   = new Date( toYMD + 'T00:00:00' );
		if ( isNaN( from.getTime() ) || isNaN( to.getTime() ) ) {
			return 0;
		}
		return Math.round( ( to.getTime() - from.getTime() ) / 86400000 );
	}

	function isValidStayRange( fromYMD, toYMD ) {
		return isValidYMD( fromYMD ) && isValidYMD( toYMD ) && nightsBetween( fromYMD, toYMD ) >= MIN_STAY_NIGHTS;
	}

	function adjacentToStayStart( ymd ) {
		return [ addDaysYMD( ymd, -1 ), addDaysYMD( ymd, 1 ) ];
	}

	function setMinStayDisabled( calendar, selectedDates ) {
		if ( ! calendar ) {
			return;
		}
		var dates = selectedDates || [];
		var disable = ( dates.length === 1 && isValidYMD( dates[ 0 ] ) )
			? adjacentToStayStart( dates[ 0 ] )
			: [];
		calendar.set(
			{ disableDates: disable },
			{ dates: false, month: false, year: false, locale: false, time: false }
		);
	}

	function setInputValue( input, value ) {
		if ( ! input ) {
			return;
		}
		input.value = value;
		input.dispatchEvent( new Event( 'change', { bubbles: true } ) );
		input.dispatchEvent( new Event( 'input', { bubbles: true } ) );
	}

	function formatRangeForDisplay( fromYMD, toYMD ) {
		var from = new Date( fromYMD + 'T00:00:00' );
		var to   = new Date( toYMD + 'T00:00:00' );
		if ( isNaN( from.getTime() ) || isNaN( to.getTime() ) ) {
			return '';
		}
		var sameYear  = from.getFullYear() === to.getFullYear();
		var sameMonth = sameYear && from.getMonth() === to.getMonth();
		var monthDay  = new Intl.DateTimeFormat( 'en-GB', { month: 'short', day: 'numeric' } );
		var dayOnly   = new Intl.DateTimeFormat( 'en-GB', { day: 'numeric' } );
		var withYear  = new Intl.DateTimeFormat( 'en-GB', { month: 'short', day: 'numeric', year: 'numeric' } );
		if ( sameMonth ) {
			return monthDay.format( from ) + ' – ' + dayOnly.format( to );
		}
		if ( sameYear ) {
			return monthDay.format( from ) + ' – ' + monthDay.format( to );
		}
		return monthDay.format( from ) + ' – ' + withYear.format( to );
	}

	function injectAnchorRules( instanceId ) {
		var anchorName = '--ibv-drp-anchor-' + instanceId;
		var styleEl = document.createElement( 'style' );
		styleEl.setAttribute( 'data-ibv-drp-anchor-styles', String( instanceId ) );
		styleEl.textContent =
			'[data-ibv-drp-anchor-source="' + instanceId + '"] {' +
				'anchor-name: ' + anchorName + ';' +
			'}' +
			'[data-ibv-drp-anchor-target="' + instanceId + '"] {' +
				'position-anchor: ' + anchorName + ';' +
			'}';
		document.head.appendChild( styleEl );
	}

	/* ── Date-range picker (one per form) ───────────────────────────── */

	function disarmHiddenGfDatepickers( form ) {
		var wraps = form.querySelectorAll( '.ibv-drp-hidden' );
		for ( var i = 0; i < wraps.length; i++ ) {
			var input = wraps[ i ].querySelector( 'input' );
			if ( input ) {
				input.classList.remove( 'gform-datepicker', 'datepicker', 'datepicker_with_icon', 'gdatepicker_with_icon' );
				input.setAttribute( 'data-initialized', 'true' );
			}
			var toggle = wraps[ i ].querySelector( '.gform-datepicker-toggle' );
			if ( toggle && toggle.parentNode ) {
				toggle.parentNode.removeChild( toggle );
			}
		}
	}

	function bindPicker( panel, form ) {
		disarmHiddenGfDatepickers( form );
		if ( form.__ibvVillaDrpBound ) {
			return;
		}

		var fromWrap = form.querySelector( '.ibv-drp-from' );
		var toWrap   = form.querySelector( '.ibv-drp-to' );
		var fromInput = fromWrap ? fromWrap.querySelector( 'input' ) : null;
		var toInput   = toWrap ? toWrap.querySelector( 'input' ) : null;
		var trigger   = form.querySelector( '[data-bob-date-range-trigger]' );
		var display   = form.querySelector( '[data-bob-date-range-display]' );
		var clearBtn  = form.querySelector( '[data-bob-date-range-clear]' );
		if ( ! fromInput || ! toInput || ! trigger ) {
			return;
		}
		form.__ibvVillaDrpBound = true;

		// Tear down any popover from a previous render of this panel.
		if ( panel.__ibvPopover && panel.__ibvPopover.parentNode ) {
			panel.__ibvPopover.parentNode.removeChild( panel.__ibvPopover );
		}

		var displayPlaceholder = display ? ( display.dataset.placeholder || display.textContent || 'Add dates' ) : '';
		var instanceId = ++instanceCount;

		var popover = document.createElement( 'div' );
		popover.className = 'ibv-drp__popover';
		popover.setAttribute( 'popover', 'auto' );
		popover.setAttribute( 'data-ibv-drp-anchor-target', String( instanceId ) );

		var calendarHost = document.createElement( 'div' );
		calendarHost.className = 'ibv-drp__calendar';
		popover.appendChild( calendarHost );
		document.body.appendChild( popover );
		panel.__ibvPopover = popover;

		var anchorEl = form.querySelector( '[data-bob-date-range-anchor]' ) || trigger;
		anchorEl.setAttribute( 'data-ibv-drp-anchor-source', String( instanceId ) );
		injectAnchorRules( instanceId );

		var calendar = null;

		function buildCalendar() {
			if ( calendar ) {
				return;
			}
			var Calendar = window.VanillaCalendarPro && window.VanillaCalendarPro.Calendar;
			if ( ! Calendar ) {
				return;
			}
			var seedFrom = isValidYMD( fromInput.value ) ? fromInput.value : '';
			var seedTo   = isValidYMD( toInput.value )   ? toInput.value   : '';
			var today    = todayYMD();

			calendar = new Calendar( calendarHost, {
				type: 'multiple',
				displayMonthsCount: 2,
				monthsToSwitch: 1,
				selectionDatesMode: 'multiple-ranged',
				enableEdgeDatesOnly: true,
				disableDatesPast: true,
				selectedTheme: 'light',
				themeAttrDetect: false,
				locale: 'en-GB',
				dateMin: today,
				displayDateMin: today,
				selectedDates: ( seedFrom && seedTo ) ? [ seedFrom, seedTo ] : [],
				firstWeekday: 1,
				onClickDate: function ( self ) {
					var dates = ( self.context.selectedDates || [] ).slice().sort();
					if ( dates.length === 2 ) {
						if ( ! isValidStayRange( dates[ 0 ], dates[ 1 ] ) ) {
							self.set(
								{
									selectedDates: [ dates[ 0 ] ],
									disableDates: adjacentToStayStart( dates[ 0 ] ),
								},
								{ dates: true, month: false, year: false, locale: false, time: false }
							);
							return;
						}
						setInputValue( fromInput, dates[ 0 ] );
						setInputValue( toInput, dates[ 1 ] );
						setMinStayDisabled( self, dates );
						return;
					}
					if ( dates.length === 0 ) {
						setInputValue( fromInput, '' );
						setInputValue( toInput, '' );
					}
					setMinStayDisabled( self, dates );
				},
			} );
			calendar.init();
		}

		function open() {
			if ( popover.matches( ':popover-open' ) ) {
				return;
			}
			buildCalendar();
			popover.showPopover();
		}

		function syncDisplay() {
			if ( ! display ) {
				return;
			}
			var f = fromInput.value;
			var t = toInput.value;
			var formatted = ( isValidYMD( f ) && isValidYMD( t ) ) ? formatRangeForDisplay( f, t ) : '';
			if ( formatted ) {
				display.textContent = formatted;
				display.classList.remove( 'is-empty' );
			} else {
				display.textContent = displayPlaceholder;
				display.classList.add( 'is-empty' );
			}
			if ( clearBtn ) {
				clearBtn.hidden = ! formatted;
			}
		}

		trigger.addEventListener( 'click', function ( ev ) {
			ev.preventDefault();
			open();
		} );

		[ fromInput, toInput ].forEach( function ( input ) {
			input.addEventListener( 'change', syncDisplay );
		} );

		if ( clearBtn ) {
			clearBtn.addEventListener( 'click', function ( ev ) {
				ev.preventDefault();
				ev.stopPropagation();
				setInputValue( fromInput, '' );
				setInputValue( toInput, '' );
				if ( calendar ) {
					calendar.set( { selectedDates: [], disableDates: [] }, { year: false, month: false, time: false } );
				}
				syncDisplay();
			} );
		}

		syncDisplay();

		form.__ibvSetDateRange = function ( fromYMD, toYMD ) {
			setInputValue( fromInput, fromYMD || '' );
			setInputValue( toInput, toYMD || '' );
			if ( calendar ) {
				calendar.set(
					{
						selectedDates: ( isValidYMD( fromYMD ) && isValidYMD( toYMD ) ) ? [ fromYMD, toYMD ] : [],
						disableDates: [],
					},
					{ year: false, month: false, time: false }
				);
			}
			syncDisplay();
		};
	}

	/* ── Pricing / gate / phone graft ───────────────────────────────── */

	function bindEnquiry( panel, form ) {
		if ( form.__ibvVillaBound ) {
			return;
		}
		form.__ibvVillaBound = true;

		var endpoint   = panel.getAttribute( 'data-bob-endpoint' ) || '';
		var propertyId = panel.getAttribute( 'data-bob-property-id' ) || '';

		var fromEl   = ( form.querySelector( '.ibv-drp-from' ) || form ).querySelector( 'input' );
		var toEl     = ( form.querySelector( '.ibv-drp-to' ) || form ).querySelector( 'input' );
		var paxWrap  = form.querySelector( '.ibv-pax' );
		var paxEl    = paxWrap ? ( paxWrap.querySelector( 'select' ) || paxWrap.querySelector( 'input' ) ) : null;
		var submitEl = form.querySelector( 'button[type="submit"], input[type="submit"]' );

		// Re-resolve the .ibv-drp inputs precisely (the fallback above is only a guard).
		var fromWrap = form.querySelector( '.ibv-drp-from' );
		var toWrap   = form.querySelector( '.ibv-drp-to' );
		fromEl = fromWrap ? fromWrap.querySelector( 'input' ) : fromEl;
		toEl   = toWrap ? toWrap.querySelector( 'input' ) : toEl;

		var phoneEl      = form.querySelector( '.gfield--type-phone input[type="tel"]' );
		var phoneFieldEl = phoneEl ? phoneEl.closest( '.gfield' ) : null;
		var utilsUrl     = panel.getAttribute( 'data-iti-utils-url' ) || '';
		var msgInvalidPhone = panel.getAttribute( 'data-bob-msg-invalid-phone' ) || '';

		// Phone error element — created in the phone field (re-created each render).
		var phoneErrorEl = null;
		if ( phoneFieldEl ) {
			phoneErrorEl = phoneFieldEl.querySelector( '[data-bob-phone-error]' );
			if ( ! phoneErrorEl ) {
				phoneErrorEl = document.createElement( 'p' );
				phoneErrorEl.className = 'ibv-enquiry-panel__phone-error';
				phoneErrorEl.setAttribute( 'data-bob-phone-error', '' );
				phoneErrorEl.setAttribute( 'role', 'alert' );
				phoneErrorEl.setAttribute( 'hidden', '' );
				phoneFieldEl.appendChild( phoneErrorEl );
			}
		}

		var iti = null;
		if ( phoneEl && typeof window.intlTelInput === 'function' ) {
			iti = window.intlTelInput( phoneEl, {
				initialCountry:   'gb',
				separateDialCode: true,
				strictMode:       true,
				placeholderNumberPolicy: 'AGGRESSIVE',
				loadUtils:        utilsUrl ? function () { return import( utilsUrl ); } : null,
			} );

			// Skip the flag button in the keyboard tab order (still mouse-clickable).
			var itiWrap    = phoneEl.closest( '.iti' );
			var countryBtn = itiWrap ? itiWrap.querySelector( '.iti__selected-country' ) : null;
			if ( countryBtn ) {
				countryBtn.setAttribute( 'tabindex', '-1' );
			}
		}

		function showPhoneError() {
			if ( phoneErrorEl && msgInvalidPhone ) {
				phoneErrorEl.textContent = msgInvalidPhone;
				phoneErrorEl.removeAttribute( 'hidden' );
			}
			if ( phoneFieldEl ) {
				phoneFieldEl.classList.add( 'has-error' );
			}
		}

		function clearPhoneError() {
			if ( phoneErrorEl ) {
				phoneErrorEl.textContent = '';
				phoneErrorEl.setAttribute( 'hidden', '' );
			}
			if ( phoneFieldEl ) {
				phoneFieldEl.classList.remove( 'has-error' );
			}
		}

		if ( phoneEl ) {
			phoneEl.addEventListener( 'input', clearPhoneError );
			phoneEl.addEventListener( 'countrychange', clearPhoneError );
		}

		var errorEl        = form.querySelector( '[data-bob-error]' );
		var msgUnavailable = panel.getAttribute( 'data-bob-msg-unavailable' ) || '';
		var msgPriceError  = panel.getAttribute( 'data-bob-msg-price-error' ) || '';
		var msgOfferPrice  = panel.getAttribute( 'data-bob-msg-offer-price' ) || '';
		var offerLinePrefix = panel.getAttribute( 'data-bob-offer-line-prefix' ) || "You're asking about:";
		var offerClearLabel = panel.getAttribute( 'data-bob-offer-clear-label' ) || 'Clear';
		var offerMode = false;

		var totalEl    = form.querySelector( '[data-bob-total-eur]' );
		var rentalEl   = form.querySelector( '[data-bob-base-rental]' );
		var adwEl      = form.querySelector( '[data-bob-adw]' );
		var cleaningEl = form.querySelector( '[data-bob-cleaning]' );

		var EUR = new Intl.NumberFormat( 'en-GB', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 } );
		var EUR_WHOLE = new Intl.NumberFormat( 'en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 } );

		// Villa-overview indicative price ("From €X / wk"):
		//   undated — probe may replace ACF with the listing probe-week rate;
		//   dated   — stay total labelled for the nights searched;
		//   clear   — restore ovStatic (probe figure if one landed, else ACF).
		var ovPrice  = document.querySelector( '.ibv-villa-overview__price' );
		var ovAmount = ovPrice ? ovPrice.querySelector( '[data-bob-from-price]' ) : null;
		var ovFrom   = ovPrice ? ovPrice.querySelector( '.ibv-villa-overview__price-from' ) : null;
		var ovUnit   = ovPrice ? ovPrice.querySelector( '.ibv-villa-overview__price-unit' ) : null;
		var ovSeason = ovPrice ? ovPrice.querySelector( '.ibv-villa-overview__price-note--season' ) : null;
		var ovDated  = ovPrice ? ovPrice.querySelector( '.ibv-villa-overview__price-note--dated' ) : null;
		// PHP-rendered "/ wk" before any dated nights label overwrites it.
		var weekUnitText = ovUnit ? ovUnit.textContent : '';
		var ovStatic = {
			text:         ovAmount ? ovAmount.textContent : '',
			onRequest:    ovAmount ? ovAmount.classList.contains( 'ibv-villa-overview__price-amount--on-request' ) : false,
			unitText:     weekUnitText,
			unitHidden:   ovUnit ? ovUnit.hidden : false,
			fromHidden:   ovFrom ? ovFrom.hidden : false,
			seasonHidden: ovSeason ? ovSeason.hidden : false,
			forAttr:      ovAmount ? ovAmount.getAttribute( 'for' ) : null,
		};
		var probeInflight = null;

		function clearOverviewPending() {
			if ( ovPrice ) {
				ovPrice.classList.remove( 'ibv-villa-overview__price--pending' );
			}
		}

		function abortProbe() {
			if ( probeInflight && typeof probeInflight.abort === 'function' ) {
				try {
					probeInflight.abort();
				} catch ( e ) {}
			}
			probeInflight = null;
		}

		function formatNightsLabel( nights ) {
			var one  = ovPrice ? ovPrice.getAttribute( 'data-bob-nights-one' ) : '';
			var many = ovPrice ? ovPrice.getAttribute( 'data-bob-nights-many' ) : '';
			var template = nights === 1 ? one : many;
			if ( ! template ) {
				return '';
			}
			return template.replace( '%d', String( nights ) );
		}

		function showDatedOverviewPrice( stayTotal, nights ) {
			if ( ! ovAmount || ! ( stayTotal > 0 ) ) {
				return;
			}
			clearOverviewPending();
			ovAmount.textContent = EUR_WHOLE.format( Math.round( stayTotal ) );
			ovAmount.classList.remove( 'ibv-villa-overview__price-amount--on-request' );
			ovAmount.removeAttribute( 'for' );
			if ( ovFrom ) {
				ovFrom.hidden = true;
			}
			if ( ovUnit ) {
				if ( nights > 0 ) {
					ovUnit.textContent = formatNightsLabel( nights );
					ovUnit.hidden = false;
				} else {
					ovUnit.hidden = true;
				}
			}
			if ( ovSeason ) {
				ovSeason.hidden = true;
			}
			if ( ovDated ) {
				ovDated.hidden = false;
			}
		}

		/**
		 * Undated probe hydrate — same chrome as ACF "From … / wk", live rate
		 * for the shared listing probe window. Does not touch the panel breakdown.
		 */
		function showProbeOverviewPrice( stayTotal ) {
			if ( ! ovAmount || ! ( stayTotal > 0 ) ) {
				return;
			}
			ovAmount.textContent = EUR_WHOLE.format( Math.round( stayTotal ) );
			ovAmount.classList.remove( 'ibv-villa-overview__price-amount--on-request' );
			ovAmount.removeAttribute( 'for' );
			if ( ovFrom ) {
				ovFrom.hidden = false;
			}
			if ( ovUnit ) {
				ovUnit.textContent = weekUnitText;
				ovUnit.hidden = false;
			}
			if ( ovSeason ) {
				ovSeason.hidden = false;
			}
			if ( ovDated ) {
				ovDated.hidden = true;
			}
			ovStatic.text         = ovAmount.textContent;
			ovStatic.onRequest    = false;
			ovStatic.forAttr      = null;
			ovStatic.unitText     = weekUnitText;
			ovStatic.unitHidden   = false;
			ovStatic.fromHidden   = false;
			ovStatic.seasonHidden = false;
			clearOverviewPending();
		}

		function resetOverviewPrice() {
			if ( ! ovAmount ) {
				return;
			}
			ovAmount.textContent = ovStatic.text;
			if ( ovStatic.onRequest ) {
				ovAmount.classList.add( 'ibv-villa-overview__price-amount--on-request' );
			} else {
				ovAmount.classList.remove( 'ibv-villa-overview__price-amount--on-request' );
			}
			if ( ovStatic.forAttr ) {
				ovAmount.setAttribute( 'for', ovStatic.forAttr );
			} else {
				ovAmount.removeAttribute( 'for' );
			}
			if ( ovFrom ) {
				ovFrom.hidden = !! ovStatic.fromHidden;
			}
			if ( ovUnit ) {
				ovUnit.textContent = ovStatic.unitText;
				ovUnit.hidden = ovStatic.unitHidden;
			}
			if ( ovSeason ) {
				ovSeason.hidden = !! ovStatic.seasonHidden;
			}
			if ( ovDated ) {
				ovDated.hidden = true;
			}
		}

		function isValidDate( s ) {
			return /^\d{4}-\d{2}-\d{2}$/.test( s || '' );
		}

		function readState() {
			return {
				date_from: fromEl ? fromEl.value : '',
				date_to:   toEl ? toEl.value : '',
				pax:       paxEl ? parseInt( paxEl.value, 10 ) || 0 : 0,
			};
		}

		function gateReady( s ) {
			return isValidDate( s.date_from ) && isValidDate( s.date_to ) && s.pax > 0;
		}

		function updateGate() {
			if ( ! submitEl ) {
				return;
			}
			if ( gateReady( readState() ) ) {
				submitEl.removeAttribute( 'disabled' );
			} else {
				submitEl.setAttribute( 'disabled', 'disabled' );
			}
		}

		function setText( el, txt ) {
			if ( el ) {
				el.textContent = txt;
			}
		}

		function revealPriceBlock() {
			panel.classList.remove( 'is-pricing-pending' );
		}

		function hidePriceBlock() {
			panel.classList.add( 'is-pricing-pending' );
		}

		// Contact fields are hidden by CSS (.is-contact-pending .ibv-contact-field)
		// until dates and guests are filled. Unavailable dates still reveal them
		// — the guest can enquire for alternatives. The submit gate only waits
		// for dates + pax, so no field-disabling is needed (keeps GF required
		// validation clean).
		function revealContactFields() {
			panel.classList.remove( 'is-contact-pending' );
			sendVillaFunnelOnce( form, 'dates_selected' );
		}

		function hideContactFields() {
			panel.classList.add( 'is-contact-pending' );
			clearPhoneError();
		}

		function showNotice( msg ) {
			if ( errorEl && msg ) {
				errorEl.textContent = msg;
				errorEl.removeAttribute( 'hidden' );
			}
		}

		function clearNotice() {
			if ( errorEl ) {
				errorEl.textContent = '';
				errorEl.setAttribute( 'hidden', '' );
			}
		}

		function setSubmissionType( value ) {
			var input = form.querySelector( '[name="input_15"]' );
			if ( input ) {
				input.value = value;
			}
		}

		function getOfferInput() {
			return form.querySelector( '[name="input_9"]' );
		}

		function readOfferFromPanel() {
			var name = panel.getAttribute( 'data-bob-offer-name' ) || '';
			if ( ! name ) {
				return null;
			}
			return {
				name: name,
				from: panel.getAttribute( 'data-bob-offer-from' ) || '',
				to:   panel.getAttribute( 'data-bob-offer-to' ) || '',
			};
		}

		function scrollPanelIntoView() {
			var reduce = window.matchMedia && window.matchMedia( '(prefers-reduced-motion: reduce)' ).matches;
			if ( typeof panel.scrollIntoView === 'function' ) {
				panel.scrollIntoView( { behavior: reduce ? 'auto' : 'smooth', block: 'start' } );
			}
		}

		function offerClearIcon() {
			var tpl = panel.querySelector( '[data-ibv-offer-clear-icon-tpl]' );
			if ( tpl && tpl.content ) {
				return tpl.content.cloneNode( true );
			}
			return document.createDocumentFragment();
		}

		function renderOfferLine( name ) {
			var line = panel.querySelector( '[data-ibv-offer-line]' );
			if ( ! line ) {
				line = document.createElement( 'div' );
				line.className = 'ibv-enquiry-panel__offer-line';
				line.setAttribute( 'data-ibv-offer-line', '' );
				var title = panel.querySelector( '.ibv-enquiry-panel__title' );
				if ( title ) {
					title.insertAdjacentElement( 'afterend', line );
				} else {
					panel.insertBefore( line, panel.firstChild );
				}
			}
			while ( line.firstChild ) {
				line.removeChild( line.firstChild );
			}

			var about = document.createElement( 'p' );
			about.className = 'ibv-enquiry-panel__offer-about';
			var kicker = document.createElement( 'span' );
			kicker.className = 'ibv-enquiry-panel__offer-kicker';
			kicker.textContent = offerLinePrefix;
			var offerName = document.createElement( 'span' );
			offerName.className = 'ibv-enquiry-panel__offer-name';
			offerName.textContent = name;
			about.appendChild( kicker );
			about.appendChild( offerName );

			var clear = document.createElement( 'a' );
			clear.className = 'ibv-enquiry-panel__offer-clear';
			clear.href = '#ibv-enquiry';
			clear.setAttribute( 'data-ibv-offer-clear', '' );
			clear.appendChild( offerClearIcon() );
			clear.appendChild( document.createTextNode( offerClearLabel ) );

			line.appendChild( about );
			line.appendChild( clear );
		}

		function removeOfferLine() {
			var line = panel.querySelector( '[data-ibv-offer-line]' );
			if ( line && line.parentNode ) {
				line.parentNode.removeChild( line );
			}
		}

		function applyOfferModeUi() {
			setSubmissionType( 'Special offer' );
			hidePriceBlock();
			resetPrices();
			showNotice( msgOfferPrice );
			var s = readState();
			if ( gateReady( s ) ) {
				revealContactFields();
			} else {
				hideContactFields();
			}
			updateGate();
		}

		function enterOfferMode( offer, opts ) {
			opts = opts || {};
			if ( ! offer || ! offer.name ) {
				return;
			}
			offerMode = true;
			abortProbe();
			clearOverviewPending();
			if ( inflight && typeof inflight.abort === 'function' ) {
				try {
					inflight.abort();
				} catch ( e ) {}
			}
			panel.classList.add( 'is-offer-mode' );
			panel.setAttribute( 'data-bob-offer-name', offer.name );
			if ( offer.from ) {
				panel.setAttribute( 'data-bob-offer-from', offer.from );
			}
			if ( offer.to ) {
				panel.setAttribute( 'data-bob-offer-to', offer.to );
			}
			var input9 = getOfferInput();
			if ( input9 ) {
				input9.value = offer.name;
			}
			if ( ! opts.skipDateSet && isValidDate( offer.from ) && isValidDate( offer.to ) ) {
				if ( typeof form.__ibvSetDateRange === 'function' ) {
					form.__ibvSetDateRange( offer.from, offer.to );
				} else {
					setInputValue( fromEl, offer.from );
					setInputValue( toEl, offer.to );
				}
			}
			renderOfferLine( offer.name );
			applyOfferModeUi();
			if ( opts.scroll ) {
				scrollPanelIntoView();
			}
		}

		function leaveOfferMode() {
			offerMode = false;
			panel.classList.remove( 'is-offer-mode' );
			panel.removeAttribute( 'data-bob-offer-name' );
			panel.removeAttribute( 'data-bob-offer-from' );
			panel.removeAttribute( 'data-bob-offer-to' );
			var input9 = getOfferInput();
			if ( input9 ) {
				input9.value = '';
			}
			removeOfferLine();
			setSubmissionType( 'Enquiry' );
			if ( gateReady( readState() ) ) {
				fetchPricing();
			} else {
				runUndatedProbe();
			}
		}

		panel.__ibvEnterOfferMode = enterOfferMode;
		panel.__ibvLeaveOfferMode = leaveOfferMode;

		if ( ! panel.__ibvOfferUiBound ) {
			panel.__ibvOfferUiBound = true;
			document.addEventListener( 'click', function ( ev ) {
				var clear = ev.target.closest( '[data-ibv-offer-clear]' );
				if ( clear && panel.contains( clear ) ) {
					ev.preventDefault();
					if ( typeof panel.__ibvLeaveOfferMode === 'function' ) {
						panel.__ibvLeaveOfferMode();
					}
					return;
				}
				var btn = ev.target.closest( '[data-ibv-offer-enquire]' );
				if ( ! btn ) {
					return;
				}
				ev.preventDefault();
				var offer = {
					name: btn.getAttribute( 'data-offer-name' ) || '',
					from: btn.getAttribute( 'data-offer-from' ) || '',
					to:   btn.getAttribute( 'data-offer-to' ) || '',
				};
				if ( offer.name && typeof panel.__ibvEnterOfferMode === 'function' ) {
					panel.__ibvEnterOfferMode( offer, { scroll: true } );
				}
			} );
		}

		function resetPrices() {
			setText( totalEl, '—' );
			setText( rentalEl, '—' );
			setText( adwEl, '—' );
			setText( cleaningEl, '—' );
			resetOverviewPrice();
		}

		function pickNumber( obj, keys ) {
			for ( var i = 0; i < keys.length; i++ ) {
				var v = obj && obj[ keys[ i ] ];
				if ( typeof v === 'number' ) {
					return v;
				}
				if ( typeof v === 'string' && v !== '' && ! isNaN( parseFloat( v ) ) ) {
					return parseFloat( v );
				}
			}
			return null;
		}

		function paint( data ) {
			var node = null;
			if ( data && Array.isArray( data.villas ) ) {
				node = data.villas.length ? data.villas[ 0 ] : null;
			} else if ( data && data.villa ) {
				node = data.villa;
			} else {
				node = data;
			}

			if ( ! node || ( node.available !== undefined && Number( node.available ) !== 1 ) ) {
				return false;
			}

			var total = pickNumber( node, [ 'eur_total_price' ] );
			var rent  = pickNumber( node, [ 'eur_base_rental' ] );
			var adw   = pickNumber( node, [ 'eur_adw_amount' ] );
			var clean = pickNumber( node, [ 'eur_extra_cleaning' ] );

			// Out of season the PMS returns available:1 with no rate card loaded —
			// eur_base_rental 0 and a total that is only ADW + cleaning. That is not a
			// price. Painting it also restores the static ACF "From" price above it via
			// resetOverviewPrice(), so the guest sees a high-season figure over a
			// fee-only total. Treat as unpriced and let the caller show the notice.
			if ( total === null || rent === null || rent <= 0 ) {
				return false;
			}

			setText( totalEl,    EUR.format( total ) );
			setText( rentalEl,   rent  !== null ? EUR.format( rent )  : '—' );
			setText( adwEl,      adw   !== null ? EUR.format( adw )   : '—' );
			setText( cleaningEl, clean !== null ? EUR.format( clean ) : '—' );

			var nights = data && data.query ? pickNumber( data.query, [ 'nights' ] ) : null;
			// eur_base_rental is the rental total for the exact dates searched. Steve
			// confirmed on 28 August that no weekly equivalent can be derived from it —
			// short-break pricing is already weighted inside the figure, so dividing by
			// nights and multiplying by seven inflates it. Show the stay total and say
			// which stay it is for.
			showDatedOverviewPrice( rent, nights );
			return true;
		}

		var inflight = null;

		/**
		 * Same probe window as the listing grid (PHP data-bob-probe-*).
		 * Overview only — never opens the panel price breakdown.
		 */
		function runUndatedProbe() {
			if ( offerMode ) {
				clearOverviewPending();
				return;
			}
			if ( ! endpoint || ! propertyId ) {
				clearOverviewPending();
				return;
			}
			if ( gateReady( readState() ) ) {
				clearOverviewPending();
				return;
			}
			var probeFrom = panel.getAttribute( 'data-bob-probe-date-from' ) || '';
			var probeTo   = panel.getAttribute( 'data-bob-probe-date-to' ) || '';
			var probePax  = panel.getAttribute( 'data-bob-probe-pax' ) || '';
			if ( ! probeFrom || ! probeTo || ! probePax ) {
				clearOverviewPending();
				return;
			}

			var url = endpoint
				+ '?villa='     + encodeURIComponent( propertyId )
				+ '&date_from=' + encodeURIComponent( probeFrom )
				+ '&date_to='   + encodeURIComponent( probeTo )
				+ '&pax='       + encodeURIComponent( probePax );

			abortProbe();
			var ctrl = ( typeof AbortController !== 'undefined' ) ? new AbortController() : null;
			probeInflight = ctrl;

			fetch( url, { method: 'GET', credentials: 'omit', signal: ctrl ? ctrl.signal : undefined } )
				.then( function ( r ) {
					if ( ! r.ok ) {
						throw new Error( 'HTTP ' + r.status );
					}
					return r.json();
				} )
				.then( function ( data ) {
					probeInflight = null;
					if ( offerMode || gateReady( readState() ) ) {
						clearOverviewPending();
						return;
					}
					var node = null;
					if ( data && Array.isArray( data.villas ) ) {
						node = data.villas.length ? data.villas[ 0 ] : null;
					} else if ( data && data.villa ) {
						node = data.villa;
					} else {
						node = data;
					}
					if ( ! node || ( node.available !== undefined && Number( node.available ) !== 1 ) ) {
						clearOverviewPending();
						return;
					}
					var rent = pickNumber( node, [ 'eur_base_rental' ] );
					if ( rent !== null && rent > 0 ) {
						showProbeOverviewPrice( rent );
					} else {
						clearOverviewPending();
					}
				} )
				.catch( function ( err ) {
					if ( err && err.name === 'AbortError' ) {
						return;
					}
					probeInflight = null;
					console.warn( '[ibv-enquiry-panel] undated probe failed', err );
					clearOverviewPending();
				} );
		}

		function fetchPricing() {
			if ( offerMode ) {
				applyOfferModeUi();
				return;
			}
			if ( ! endpoint || ! propertyId ) {
				return;
			}
			var s = readState();
			if ( ! gateReady( s ) ) {
				// Abort an in-flight probe only once the guest has started a
				// date selection — changing pax alone must not cancel the
				// undated "From" hydrate.
				if ( isValidDate( s.date_from ) || isValidDate( s.date_to ) ) {
					abortProbe();
					clearOverviewPending();
				}
				resetPrices();
				clearNotice();
				hidePriceBlock();
				hideContactFields();
				setSubmissionType( 'Enquiry' );
				updateGate();
				return;
			}
			abortProbe();
			clearOverviewPending();
			clearNotice();

			var url = endpoint
				+ '?villa='     + encodeURIComponent( propertyId )
				+ '&date_from=' + encodeURIComponent( s.date_from )
				+ '&date_to='   + encodeURIComponent( s.date_to )
				+ '&pax='       + encodeURIComponent( String( s.pax ) );

			if ( inflight && typeof inflight.abort === 'function' ) {
				try {
					inflight.abort();
				} catch ( e ) {}
			}
			var ctrl = ( typeof AbortController !== 'undefined' ) ? new AbortController() : null;
			inflight = ctrl;

			fetch( url, { method: 'GET', credentials: 'omit', signal: ctrl ? ctrl.signal : undefined } )
				.then( function ( r ) {
					if ( ! r.ok ) {
						throw new Error( 'HTTP ' + r.status );
					}
					return r.json();
				} )
				.then( function ( data ) {
					if ( offerMode ) {
						applyOfferModeUi();
						return;
					}
					if ( paint( data ) ) {
						clearNotice();
						revealPriceBlock();
						revealContactFields();
						sendVillaFunnelOnce( form, 'price_shown' );
						setSubmissionType( 'Request to Book' );
					} else {
						resetPrices();
						hidePriceBlock();
						revealContactFields();
						showNotice( msgUnavailable );
						sendVillaFunnelOnce( form, 'unavailable_shown' );
						setSubmissionType( 'Enquiry' );
					}
					updateGate();
				} )
				.catch( function ( err ) {
					if ( err && err.name === 'AbortError' ) {
						return;
					}
					if ( offerMode ) {
						applyOfferModeUi();
						return;
					}
					console.warn( '[ibv-enquiry-panel] pricing fetch failed', err );
					resetPrices();
					hidePriceBlock();
					revealContactFields();
					showNotice( msgPriceError );
					setSubmissionType( 'Enquiry' );
					updateGate();
				} );
		}

		var debounceTimer = null;
		function schedule() {
			updateGate();
			if ( debounceTimer ) {
				clearTimeout( debounceTimer );
			}
			debounceTimer = setTimeout( fetchPricing, 300 );
		}

		[ fromEl, toEl, paxEl ].forEach( function ( el ) {
			if ( ! el ) {
				return;
			}
			el.addEventListener( 'change', schedule );
			el.addEventListener( 'input', schedule );
		} );

		// Strict phone validation + E.164 write before GF serialises. Capture
		// phase so we can block GF's AJAX submit on an invalid number; fail-open
		// if utils.js hasn't loaded so an enquiry is never lost to a missing script.
		form.addEventListener( 'submit', function ( ev ) {
			if ( ! iti || ! phoneEl || panel.classList.contains( 'is-contact-pending' ) ) {
				return;
			}
			var valid = true;
			try {
				valid = iti.isValidNumber() === true;
			} catch ( e ) {
				valid = true;
			}
			if ( ! valid ) {
				ev.preventDefault();
				ev.stopImmediatePropagation();
				sendFormHealthEvent( formIdFromForm( form ), 'phone_blocked', phoneBlockedDetail( iti, phoneEl ) );
				showPhoneError();
				try {
					phoneEl.focus();
				} catch ( e2 ) {}
				return;
			}
			clearPhoneError();
			try {
				phoneEl.value = iti.getNumber();
			} catch ( e3 ) {}
		}, true );

		var initialOffer = readOfferFromPanel();
		if ( initialOffer ) {
			enterOfferMode( initialOffer, { scroll: false, skipDateSet: true } );
		} else {
			setSubmissionType( 'Enquiry' );
			updateGate();
			if ( gateReady( readState() ) ) {
				fetchPricing();
			} else {
				runUndatedProbe();
			}
		}
	}

	/* ── Boot + GF re-render ─────────────────────────────────────────── */

	function boot() {
		var panels = document.querySelectorAll( '[data-bob-enquiry-panel]' );
		for ( var i = 0; i < panels.length; i++ ) {
			var panel = panels[ i ];
			var form  = panel.querySelector( '.ibv-gform form[id^="gform_"]' );
			if ( ! form ) {
				continue;
			}
			bindPicker( panel, form );
			bindEnquiry( panel, form );
		}
	}

	if ( document.readyState === 'loading' ) {
		document.addEventListener( 'DOMContentLoaded', boot );
	} else {
		boot();
	}

	// GF re-renders the form on AJAX (validation errors). Re-bind on the fresh
	// DOM. 3.0 still fires the jQuery `gform_post_render` event; keep the
	// gform.addAction twin so a future build that drops the jQuery event
	// cannot skip us. boot() is idempotent (per-form __ibvVilla* guards).
	if ( window.jQuery ) {
		window.jQuery( document ).on( 'gform_post_render', boot );
	}
	if ( window.gform && typeof window.gform.addAction === 'function' ) {
		window.gform.addAction( 'gform_post_render', boot );
	}
}() );
