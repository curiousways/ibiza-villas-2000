<?php
/**
 * Ibiza Villas 2000 theme bootstrap.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'after_setup_theme', 'ibv_theme_setup' );
function ibv_theme_setup() {
	add_theme_support( 'title-tag' );
	add_theme_support( 'post-thumbnails' );
	add_theme_support(
		'html5',
		[
			'search-form',
			'comment-form',
			'comment-list',
			'gallery',
			'caption',
			'style',
			'script',
		]
	);
	load_theme_textdomain( 'ibv', get_template_directory() . '/languages' );
}

/**
 * Output the bundled IV2000 logo (SVG). Not configurable in admin.
 *
 * @param array $args {
 *     Optional. Arguments.
 *
 *     @type string $link_class Classes for the home link (include layout classes).
 *     @type string $img_class  Classes for the img element.
 *     @type string $variant    'default' | 'on-dark'. Uses ibv-logo.svg vs ibv-logo-on-dark.svg.
 * }
 */
function ibv_the_theme_logo( array $args = [] ) {
	$args = wp_parse_args(
		$args,
		[
			'link_class' => 'custom-logo-link',
			'img_class'  => 'custom-logo',
			'variant'    => 'default',
		]
	);
	$home = home_url( '/' );
	$file = ( 'on-dark' === $args['variant'] ) ? 'ibv-logo-on-dark.svg' : 'ibv-logo.svg';
	$src  = get_template_directory_uri() . '/assets/brand/' . $file;
	$name = get_bloginfo( 'name', 'display' );
	printf(
		'<a href="%1$s" class="%2$s" rel="home"><img class="%3$s" src="%4$s" width="842" height="229" alt="%5$s" decoding="async" /></a>',
		esc_url( $home ),
		esc_attr( $args['link_class'] ),
		esc_attr( $args['img_class'] ),
		esc_url( $src ),
		esc_attr( $name )
	);
}

/**
 * Bundled site icon. Replaces the Customizer media file (old cropped logo).
 *
 * @param int $size Pixel size requested by core.
 * @return string
 */
function ibv_bundled_favicon_url( $size = 512 ) {
	$size = (int) $size;
	if ( $size <= 32 ) {
		$file = 'favicon-32.png';
	} elseif ( $size <= 180 ) {
		$file = 'favicon-180.png';
	} elseif ( $size <= 192 ) {
		$file = 'favicon-192.png';
	} elseif ( $size <= 270 ) {
		$file = 'favicon-270.png';
	} else {
		$file = 'favicon-512.png';
	}
	$path = get_template_directory() . '/assets/brand/' . $file;
	$url  = get_template_directory_uri() . '/assets/brand/' . $file;
	if ( is_readable( $path ) ) {
		$url = add_query_arg( 'ver', (string) filemtime( $path ), $url );
	}
	return $url;
}

/**
 * Point every core site-icon URL at the bundled files.
 *
 * @param string $url  Attachment URL.
 * @param int    $size Requested size.
 * @return string
 */
function ibv_get_bundled_site_icon_url( $url, $size ) {
	unset( $url );
	return ibv_bundled_favicon_url( $size );
}
add_filter( 'get_site_icon_url', 'ibv_get_bundled_site_icon_url', 10, 2 );

/**
 * Always print the bundled icon, even if Customizer Site Icon is empty.
 */
function ibv_replace_core_site_icon() {
	remove_action( 'wp_head', 'wp_site_icon', 99 );
	remove_action( 'login_head', 'wp_site_icon', 99 );
	remove_action( 'admin_head', 'wp_site_icon', 99 );
	add_action( 'wp_head', 'ibv_the_site_icon', 99 );
	add_action( 'login_head', 'ibv_the_site_icon', 99 );
	add_action( 'admin_head', 'ibv_the_site_icon', 99 );
}
add_action( 'after_setup_theme', 'ibv_replace_core_site_icon' );

/**
 * Same markup as core wp_site_icon(), using bundled files.
 */
function ibv_the_site_icon() {
	$meta_tags = array(
		sprintf( '<link rel="icon" href="%s" sizes="32x32" />', esc_url( ibv_bundled_favicon_url( 32 ) ) ),
		sprintf( '<link rel="icon" href="%s" sizes="192x192" />', esc_url( ibv_bundled_favicon_url( 192 ) ) ),
		sprintf( '<link rel="apple-touch-icon" href="%s" />', esc_url( ibv_bundled_favicon_url( 180 ) ) ),
		sprintf( '<meta name="msapplication-TileImage" content="%s" />', esc_url( ibv_bundled_favicon_url( 270 ) ) ),
	);
	$meta_tags = apply_filters( 'site_icon_meta_tags', $meta_tags );
	foreach ( $meta_tags as $meta_tag ) {
		echo "$meta_tag\n"; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- built with esc_url above.
	}
}

add_action( 'wp_enqueue_scripts', 'ibv_theme_enqueue' );
function ibv_theme_enqueue() {
	// The aggregate `ibv-base` handle is registered in ibv-core's shared-assets.php.
	if ( wp_style_is( 'ibv-base', 'registered' ) ) {
		wp_enqueue_style( 'ibv-base' );
	}
	if ( wp_style_is( 'ibv-site-chrome', 'registered' ) ) {
		wp_enqueue_style( 'ibv-site-chrome' );
	}
	// Header mobile-menu toggle (registered in ibv-core's shared-assets.php).
	if ( wp_script_is( 'ibv-site-nav', 'registered' ) ) {
		wp_enqueue_script( 'ibv-site-nav' );
	}
}

/**
 * Strip emoji bloat — not used on this site.
 */
remove_action( 'wp_head', 'print_emoji_detection_script', 7 );
remove_action( 'wp_print_styles', 'print_emoji_styles' );
