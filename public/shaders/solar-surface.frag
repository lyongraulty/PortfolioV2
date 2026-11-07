#version 300 es
// =============================================================================
//  SOLAR SURFACE — roiling photosphere, loops, flares, corona, nebula
// -----------------------------------------------------------------------------
//  Self-contained GLSL ES 3.00 fragment shader (WebGL2). No textures.
//
//  Host uniforms:
//    iResolution     vec3   (width, height, 1)
//    iTime           float  seconds
//    iMouse          vec4   xy = drag position in px, z > 0 while held (orbit)
//    iCameraMode     int    0 = auto sequence, 1–4 = fixed shot (see CAMERA)
//    iPrevCameraMode int    the shot we are transitioning FROM
//    iModeTime       float  iTime at which iCameraMode last changed
//
//  SHADERTOY: delete the HOST HEADER and HOST FOOTER blocks and un-comment the
//  SHADERTOY block below them.
//
//  Scene: the sun is a unit sphere at the origin. Everything is emissive.
//    surface   analytic ray/sphere hit, shaded with warped + swirled FBM,
//              granulation (animated Voronoi), active regions, sunspots,
//              dark filaments and per-channel limb darkening
//    loops     magnetic loops / prominences: tubes along half-ellipses rooted
//              in the surface, raymarched only inside each loop's bounding
//              sphere. Twisted strands, plasma flowing along the arc.
//    flares    loops occasionally flash: the loop, its footpoints on the
//              surface and a soft halo all brighten, then decay
//    chromo    thin spiky red rim at the limb (analytic)
//    corona    faint volumetric streamers (raymarched)
//    space     emission nebula + sparse stars
//
//  COLOUR: SPECTRAL_STYLE blends between two references:
//    0 = white-light / visible continuum (e.g. SDO HMI, DKIST Inouye): golden
//        granulated disk, strong limb darkening to orange
//    1 = hydrogen-alpha / 304 Å (amateur H-alpha, SDO AIA 304): deep orange
//        mottled disk, dark filaments, bright red-orange prominences
// =============================================================================

// ---- HOST HEADER (remove for Shadertoy) -------------------------------------
precision highp float;
uniform vec3  iResolution;
uniform float iTime;
uniform vec4  iMouse;
uniform int   iCameraMode;
uniform int   iPrevCameraMode;
uniform float iModeTime;
out vec4 fragColor_out;
// ---- END HOST HEADER --------------------------------------------------------

// ---- SHADERTOY (un-comment when pasting into Shadertoy) ---------------------
// #define iCameraMode     0
// #define iPrevCameraMode 0
// #define iModeTime       0.0
// -----------------------------------------------------------------------------


// =============================================================================
//  PARAMETERS
// =============================================================================

// ---- Look ---------------------------------------------------------------------
#define SPECTRAL_STYLE      0.8     // 0 = white light, 1 = H-alpha / 304 Å (see header)
#define SURFACE_BRIGHTNESS  1.0     // HDR brightness of the disk
#define EXPOSURE            1.0
#define GAMMA               2.2

// ---- Surface motion ---------------------------------------------------------------
#define TIME_SCALE          1.0
#define ROIL_SPEED          0.035   // speed of the large plasma flow
#define TWIST_AMOUNT        1.4     // swirl of the flow (0 = straight warp, 2 = vortical)
#define TWIST_SPEED         0.05    // how fast the swirl direction turns
#define WARP_AMOUNT         1.3     // domain-warp strength (organic distortion)
#define SUN_ROTATION        0.0     // rigid rotation (rad/s). Real rotation is invisibly slow

// ---- Surface detail -----------------------------------------------------------------
#define ROIL_SCALE          3.0     // size of the large convection / mottling pattern
#define ROIL_CONTRAST       1.8
#define FIBRIL_STRENGTH     0.6     // bright stringy fibrils (stronger in H-alpha)
#define GRANULATION         0.8     // rice-grain convection cells (stronger in white light)
#define GRAN_SCALE          70.0    // granules across a unit radius
#define GRAN_SPEED          0.25    // granule wobble
#define ACTIVITY            1.0     // active regions: bright plage + sunspots
#define SUNSPOTS            1.0
#define FILAMENTS           0.8     // dark sinuous filaments on the disk

// ---- Loops / prominences / flares --------------------------------------------------------
#define LOOP_COUNT          9       // includes 2 always-on hero prominences
#define LOOP_STEPS          36      // march steps per loop (only where a ray meets it)
#define LOOP_BRIGHTNESS     1.2
#define LOOP_THICKNESS      1.0
#define LOOP_LIFETIME       38.0    // seconds a loop lives before respawning elsewhere
#define LOOP_FLOW_SPEED     0.35    // plasma flowing along the arcs
#define LOOP_TWIST          2.5     // turns of the twisted strands along a loop
#define LOOP_ABSORB         0.9     // how dark loops read when seen against the disk
#define FLARE_CHANCE        0.45    // fraction of loop lifetimes that end in a flare
#define FLARE_STRENGTH      1.0

// ---- Atmosphere ----------------------------------------------------------------------------
#define CHROMO_STRENGTH     1.2     // red spiky rim at the limb
#define CORONA_STRENGTH     0.07
#define CORONA_RADIUS       3.4     // in solar radii
#define CORONA_STEPS        40
#define GLOW_STRENGTH       0.35    // lens glow around the disk

// ---- Space ---------------------------------------------------------------------------------
#define NEBULA_STRENGTH     0.09
#define STAR_DENSITY        0.012
#define STAR_BRIGHTNESS     0.3

// ---- Camera ---------------------------------------------------------------------------------
#define AUTO_SHOT_LENGTH    16.0    // seconds per shot in auto mode (0)
#define AUTO_BLEND          5.0     // seconds of each auto transition
#define MODE_BLEND          3.0     // seconds to glide when the mode is switched by hand
#define SCAN_SPEED          1.0     // mode 3 travel speed
#define SCAN_ALTITUDE       0.2     // mode 3 height above the surface (solar radii)


// =============================================================================
//  NOISE
// =============================================================================

const float PI  = 3.14159265359;
const float TAU = 6.28318530718;

float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }

float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}

vec3 hash33(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.xxy + p.yxx) * p.zyx);
}

float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash13(i),                  hash13(i + vec3(1, 0, 0)), f.x),
                   mix(hash13(i + vec3(0, 1, 0)),  hash13(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash13(i + vec3(0, 0, 1)),  hash13(i + vec3(1, 0, 1)), f.x),
                   mix(hash13(i + vec3(0, 1, 1)),  hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

const mat3 OCT_ROT = mat3( 0.00,  0.80,  0.60,
                          -0.80,  0.36, -0.48,
                          -0.60, -0.48,  0.64);

float fbm(vec3 p, int oct) {
    float s = 0.0, a = 0.5, n = 0.0;
    for (int i = 0; i < 6; i++) {
        if (i >= oct) break;
        s += a * noise3(p); n += a;
        p = OCT_ROT * p * 2.03; a *= 0.5;
    }
    return s / n;
}

// FBM with level-of-detail: octaves smaller than a pixel fade to their mean,
// so the far disk does not shimmer. fw = pixel footprint in p-units.
float fbmL(vec3 p, int oct, float fw) {
    float s = 0.0, a = 0.5, n = 0.0, freq = 1.0;
    for (int i = 0; i < 6; i++) {
        if (i >= oct) break;
        float keep = 1.0 - smoothstep(0.35, 0.9, fw * freq);
        s += a * mix(0.5, noise3(p), keep); n += a;
        p = OCT_ROT * p * 2.03; freq *= 2.03; a *= 0.5;
    }
    return s / n;
}

// Animated 3D Voronoi: returns (F1, F2) distances. Used for granulation.
vec2 voronoi(vec3 p, float t) {
    vec3 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0;
    for (int z = -1; z <= 1; z++)
    for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
        vec3 g = vec3(x, y, z);
        vec3 o = hash33(i + g);
        o = 0.5 + 0.38 * sin(t + TAU * o);
        vec3 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
    return sqrt(vec2(d1, d2));
}

vec3 rotateAxis(vec3 v, vec3 k, float a) {
    float c = cos(a), s = sin(a);
    return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
}

// Orthonormal basis around a unit vector.
void basis(vec3 n, out vec3 e1, out vec3 e2) {
    vec3 a = abs(n.y) < 0.95 ? vec3(0, 1, 0) : vec3(1, 0, 0);
    e1 = normalize(cross(a, n));
    e2 = cross(n, e1);
}

vec2 sphereIntersect(vec3 ro, vec3 rd, vec3 c, float r) {
    vec3 oc = ro - c;
    float b = dot(oc, rd);
    float h = b * b - (dot(oc, oc) - r * r);
    if (h < 0.0) return vec2(1e9, -1e9);
    h = sqrt(h);
    return vec2(-b - h, -b + h);
}

float gT;   // animated time


// =============================================================================
//  COLOUR — palettes sampled from solar photography
// -----------------------------------------------------------------------------
//  v is a 0..~1.2 "temperature/brightness" value from the surface field.
//  Both ramps go dark → mid → hot; ACES later rolls the hottest parts to white.
// =============================================================================

vec3 ramp5(float v, vec3 c0, vec3 c1, vec3 c2, vec3 c3, vec3 c4) {
    vec3 c = mix(c0, c1, smoothstep(0.00, 0.35, v));
    c = mix(c, c2, smoothstep(0.35, 0.60, v));
    c = mix(c, c3, smoothstep(0.60, 0.85, v));
    return mix(c, c4, smoothstep(0.85, 1.15, v));
}

vec3 paletteWhiteLight(float v) {   // SDO HMI / DKIST continuum, through a solar filter
    return ramp5(v, vec3(0.20, 0.06, 0.01), vec3(0.80, 0.36, 0.07),
                    vec3(1.00, 0.66, 0.26), vec3(1.00, 0.86, 0.58), vec3(1.00, 0.97, 0.88));
}

vec3 paletteHalpha(float v) {       // H-alpha / AIA 304 as usually colourised
    return ramp5(v, vec3(0.08, 0.01, 0.00), vec3(0.45, 0.07, 0.01),
                    vec3(0.85, 0.24, 0.03), vec3(1.00, 0.48, 0.10), vec3(1.00, 0.80, 0.45));
}

vec3 sunPalette(float v) {
    return mix(paletteWhiteLight(v), paletteHalpha(v), SPECTRAL_STYLE);
}

// Prominence / loop emission colour (H-alpha red → orange; flares go white).
vec3 loopColor(float heat) {
    vec3 ha  = vec3(1.00, 0.20, 0.04);
    vec3 wl  = vec3(1.00, 0.42, 0.12);
    vec3 c = mix(wl, ha, SPECTRAL_STYLE);
    return mix(c, vec3(1.0, 0.92, 0.82), clamp(heat, 0.0, 1.0));
}


// =============================================================================
//  LOOPS — parameters
// -----------------------------------------------------------------------------
//  Each loop is a half-ellipse standing on the surface:
//    c     unit direction of its centre (between the two footpoints)
//    tdir  tangent direction from foot A to foot B
//    s     half-distance between footpoints   H  height     w  tube radius
//  Loops 0–1 are permanent "hero" prominences placed on the limb as seen from
//  the default camera. The others live for LOOP_LIFETIME seconds, grow, fade
//  and respawn at a new random place; some of their lives end in a flare.
// =============================================================================

#define HERO_DIR normalize(vec3(-0.93, 0.36, 0.06))   // main prominence (the LIMB shot frames it)

struct Loop {
    vec3  c, tdir, bdir;
    float s, H, w, env, flare, seed;
};

Loop getLoop(int i, float t) {
    Loop L;
    float fi = float(i);

    if (i < 2) {
        // Hero prominences — always present, slowly breathing.
        L.c    = i == 0 ? HERO_DIR : normalize(vec3(0.80, -0.58, 0.12));
        L.s    = i == 0 ? 0.20 : 0.11;
        L.H    = (i == 0 ? 0.38 : 0.22) * (1.0 + 0.08 * sin(t * 0.07 + fi));
        L.w    = (i == 0 ? 0.026 : 0.018) * LOOP_THICKNESS;
        L.env  = 1.0;
        L.seed = fi * 13.7;
        // Arch plane faces the WHOLE-disk camera (+Z), so the full arch reads.
        L.tdir = normalize(cross(L.c, vec3(0.0, 0.0, 1.0)));
        // Hero 1 flares every ~31 s.
        float ph = fract(t / 31.0 + 0.62);
        L.flare = (i == 1) ? smoothstep(0.0, 0.015, ph) * exp(-ph * 14.0) : 0.0;
    } else {
        float offset = hash11(fi * 7.31);
        float cyc    = t / LOOP_LIFETIME + offset;
        float gen    = floor(cyc);
        float life   = fract(cyc);
        float sd     = fi * 31.7 + gen * 11.3;
        L.seed = sd;

        // Spawn in the active latitude belts (±10–35°), random longitude.
        float lat = (hash11(sd + 1.0) < 0.5 ? -1.0 : 1.0) * mix(0.17, 0.62, hash11(sd + 2.0));
        float lon = hash11(sd + 3.0) * TAU;
        L.c = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
        vec3 e1, e2; basis(L.c, e1, e2);
        float o = hash11(sd + 4.0) * TAU;
        L.tdir = e1 * cos(o) + e2 * sin(o);

        L.s  = mix(0.05, 0.16, hash11(sd + 5.0));
        float grow = smoothstep(0.0, 0.55, life);
        L.H  = mix(0.06, 0.26, hash11(sd + 6.0)) * mix(0.35, 1.0, grow);
        L.w  = mix(0.012, 0.02, hash11(sd + 7.0)) * LOOP_THICKNESS;
        L.env = smoothstep(0.0, 0.12, life) * (1.0 - smoothstep(0.8, 1.0, life));

        bool flares = hash11(sd + 8.0) < FLARE_CHANCE;
        float fp = life - 0.45;                         // flare peaks mid-life
        L.flare = flares ? smoothstep(-0.006, 0.0, fp) * exp(-max(fp, 0.0) * 18.0) : 0.0;
    }
    L.bdir = cross(L.c, L.tdir);
    return L;
}

// Density of one strand: tube around a half-ellipse (feet at ±s, height H).
float strandDensity(Loop L, vec3 p, float s, float H, float zOff, float k, out float dOut) {
    float x  = dot(p, L.tdir);
    float y  = dot(p, L.c);
    float z  = dot(p, L.bdir) - zOff;
    float y0 = sqrt(max(1.0 - s * s, 0.0));          // footpoints sit on the sphere

    // Closest point on the upper half-ellipse (approximate, via angle).
    vec2  e   = vec2(x / s, (y - y0) / H);
    float ang = atan(max(e.y, 0.0), e.x);           // 0 .. PI along the arc
    vec2  q   = vec2(s * cos(ang), H * sin(ang));
    vec2  dv  = vec2(x, y - y0) - q;
    float d   = length(vec3(dv, z));
    float along = ang / PI;
    dOut = d;

    // Twisted rope: brightness rotates around the tube along the arc.
    vec2  nrm    = normalize(q / vec2(s * s, H * H) + 1e-5);
    float psi    = atan(z, dot(dv, nrm));
    float strand = 0.75 + 0.25 * sin(psi + along * LOOP_TWIST * TAU - gT * 0.6 + k * 2.1);

    // Plasma knots flowing along the loop, draining toward the feet.
    float flow = noise3(vec3(along * 11.0 - gT * LOOP_FLOW_SPEED * 6.0 + k * 3.7, d / L.w * 0.5, L.seed + k));
    flow = 0.2 + 1.3 * flow * flow;

    // Soft core + wider fuzzy sheath, so it reads as gas, not wire.
    float w2   = L.w * L.w;
    float tube = exp(-d * d / w2) + 0.12 * exp(-d * d / (w2 * 5.0));
    float shape = 0.7 + 0.5 * pow(abs(cos(ang)), 4.0);   // dense feet, thin crown
    return tube * strand * flow * shape;
}

// A loop is a bundle of strands (3 for hero prominences, 2 otherwise), each
// with its own span, height and sideways offset. The sample point is first
// displaced by noise so the bundle is ragged rather than geometric.
float loopDensity(Loop L, vec3 p, int strands, out float glow) {
    vec3 wp = p * 9.0 / max(L.H, 0.1) + vec3(0.0, gT * 0.15, L.seed);
    p += (vec3(noise3(wp), noise3(wp + 7.1), noise3(wp + 13.3)) - 0.5) * L.w * 1.6;

    float sum = 0.0, dMin = 1e9, dd;
    for (int k = 0; k < 3; k++) {
        if (k >= strands) break;
        float fk = float(k);
        float sk = L.s * (1.0 - 0.14 * fk) * (1.0 + 0.05 * sin(L.seed + fk));
        float hk = L.H * (1.0 - 0.12 * fk + 0.08 * sin(L.seed * 1.3 + fk));
        float zk = (fk - 0.5 * float(strands - 1)) * L.w * 1.2;
        sum += strandDensity(L, p, sk, hk, zk, fk, dd);
        dMin = min(dMin, dd);
    }
    float gw = dMin / (L.w * 2.5);
    glow = exp(-gw * gw);                            // soft halo, used by flares
    return sum * L.env / float(strands) * 1.6;
}

// =============================================================================
//  SURFACE SHADING
// -----------------------------------------------------------------------------
//  n  = unit surface normal (sun-local)     mu = cos(view angle)
//  fw = pixel footprint on the surface (world units), drives detail LOD
//
//  1. Roiling flow: two-level domain warp. The first warp vector is made
//     tangent to the sphere and rotated around the normal by an angle that
//     itself varies in space and time — that rotation is the "twist".
//  2. Granulation: animated Voronoi cells, bright centres, dark lanes.
//  3. Active regions in latitude belts: bright plage, sunspots (umbra +
//     penumbra), and long dark filaments elsewhere.
//  4. Per-channel limb darkening: blue darkens fastest, so the limb reddens.
// =============================================================================

vec3 shadeSurface(vec3 n, float mu, float fw, out float heat) {
    float t = gT;
    vec3  p = n * ROIL_SCALE;

    // --- 1. Swirling warped flow ----------------------------------------------
    vec3 drift = vec3(0.7, 0.3, -0.5) * t * ROIL_SPEED;
    vec3 w1 = vec3(fbm(p + drift, 3), fbm(p + drift + 5.2, 3), fbm(p + drift + 9.7, 3)) - 0.5;
    w1 -= n * dot(w1, n);                                       // keep it tangent
    float swirl = TWIST_AMOUNT * (fbm(p * 0.6 + 17.0 + drift * 0.5, 2) - 0.5) * TAU + t * TWIST_SPEED;
    vec3 p2 = p + (w1 * cos(swirl) + cross(n, w1) * sin(swirl)) * WARP_AMOUNT;

    vec3 w2 = vec3(fbm(p2 * 1.9 - drift, 2), fbm(p2 * 1.9 - drift + 3.3, 2), fbm(p2 * 1.9 - drift + 7.1, 2)) - 0.5;
    vec3 p3 = p2 + w2 * 0.7;

    float fwp    = fw * ROIL_SCALE;
    float plasma = fbmL(p3 * 2.2 + drift * 1.5, 5, fwp * 2.2);
    float ridge  = 1.0 - abs(2.0 * fbmL(p3 * 5.5 - drift, 4, fwp * 5.5) - 1.0);
    ridge = ridge * ridge * ridge;
    float fine   = fbmL(p3 * 13.0 + drift * 2.0, 3, fwp * 13.0);   // small mottling

    // --- 2. Granulation ----------------------------------------------------------
    vec3  gp   = n * GRAN_SCALE + drift * 3.0;
    gp += (vec3(noise3(gp * 0.7), noise3(gp * 0.7 + 5.0), noise3(gp * 0.7 + 9.0)) - 0.5) * 0.9;
    vec2  vo   = voronoi(gp, t * GRAN_SPEED);
    float gran = smoothstep(0.0, 0.55, vo.y - vo.x) * (1.0 - 0.5 * vo.x * vo.x);
    float granKeep = 1.0 - smoothstep(0.25, 0.8, fw * GRAN_SCALE);

    // --- 3. Activity -----------------------------------------------------------------
    float lat   = abs(n.y);
    float belt  = exp(-pow((lat - 0.32) / 0.16, 2.0));
    float act   = smoothstep(0.52, 0.72, fbm(n * 1.7 + 31.0, 3)) * belt * ACTIVITY;
    float spotF = act * fbm(n * 7.5 + 3.0, 3);
    float umbra = smoothstep(0.38, 0.44, spotF) * SUNSPOTS;
    float pen   = smoothstep(0.29, 0.38, spotF) * SUNSPOTS;
    // Penumbra filaments: radial streaks around each spot.
    float penStreak = 0.75 + 0.25 * noise3(n * 140.0 + spotF * 30.0);

    float filF  = fbm(n * 2.2 + 77.0 + drift * 0.2, 3);
    float fil   = (1.0 - smoothstep(0.004, 0.045, abs(filF - 0.5)))
                * smoothstep(0.52, 0.66, fbm(n * 1.3 + 50.0, 2)) * (1.0 - belt * 0.6) * FILAMENTS;

    // --- Combine -------------------------------------------------------------------------
    float gWeight = GRANULATION * mix(1.0, 0.04, SPECTRAL_STYLE);
    float fWeight = FIBRIL_STRENGTH * mix(0.4, 1.0, SPECTRAL_STYLE);
    float v = 0.44
            + 0.6 * (plasma - 0.5) * ROIL_CONTRAST
            + 0.5 * (ridge - 0.25) * fWeight
            + 0.3 * (fine - 0.5) * fWeight
            + 0.22 * (gran - 0.55) * gWeight * granKeep
            + 0.30 * act * (0.4 + ridge) * mix(0.5, 1.0, SPECTRAL_STYLE);
    v *= 1.0 - 0.45 * pen * (1.0 - umbra) * penStreak - 0.5 * umbra;
    v *= 1.0 - mix(0.15, 0.55, SPECTRAL_STYLE) * fil;

    // --- Flare ribbons at loop footpoints ---------------------------------------------------
    heat = 0.0;
    for (int i = 0; i < LOOP_COUNT; i++) {
        Loop L = getLoop(i, t);
        if (L.flare < 0.01) continue;
        vec3 fa = normalize(L.c - L.tdir * L.s), fb = normalize(L.c + L.tdir * L.s);
        float da = length(n - fa), db = length(n - fb);
        float rib = exp(-da * da / 0.0012) + exp(-db * db / 0.0012);
        float halo = exp(-min(da, db) / 0.05);
        heat += L.flare * (rib * 1.5 + halo * 0.25) * FLARE_STRENGTH;
    }
    v += heat * 0.8;

    // --- 4. Colour + limb darkening ----------------------------------------------------------
    vec3 col = sunPalette(v);
    vec3 u   = mix(vec3(0.48, 0.66, 0.82), vec3(0.42, 0.58, 0.72), SPECTRAL_STYLE);  // R,G,B
    vec3 ld  = 1.0 - u * (1.0 - pow(vec3(mu), vec3(0.75)));
    col *= ld;
    col += vec3(1.0, 0.9, 0.8) * heat * 1.5;                     // flare white-hot core
    return col * SURFACE_BRIGHTNESS;
}


// =============================================================================
//  CORONA (faint, volumetric) — cut-down version of the eclipse field
// =============================================================================

float coronaDensity(vec3 p) {
    float r = length(p);
    float h = r - 1.0;
    if (h < 0.0) return 0.0;
    vec3  n = p / r;
    float drift = gT * 0.01;
    vec3  nw = normalize(n + (vec3(noise3(n * 2.2 + drift), noise3(n * 2.2 + 17.3), noise3(n * 2.2 + 41.7)) - 0.5) * 0.4);
    float lobes = smoothstep(0.38, 0.72, fbm(nw * 1.6 + 3.1, 3));
    float belt  = exp(-nw.y * nw.y * 5.0);
    float rays  = fbm(nw * 9.0 + vec3(0.0, h * 0.12, drift), 3);
    rays = 0.1 + 3.0 * rays * rays * rays;
    float mask = pow(mix(0.05, 1.0, belt * lobes), 1.0 + h);
    float fade = 1.0 - smoothstep(CORONA_RADIUS * 0.55, CORONA_RADIUS, r);
    return (exp(-h * 9.0) * 1.2 + exp(-h * 1.0) * mask * rays) * fade;
}

vec3 marchCorona(vec3 ro, vec3 rd, float tStop, float jitter) {
    vec2 tb = sphereIntersect(ro, rd, vec3(0.0), CORONA_RADIUS);
    if (tb.x > tb.y || tb.y < 0.0) return vec3(0.0);
    float t = max(tb.x, 0.0), t1 = min(tb.y, tStop);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < CORONA_STEPS; i++) {
        if (t > t1) break;
        float h  = length(ro + rd * t) - 1.0;
        float dt = min(clamp(0.04 + 0.22 * h, 0.04, 0.4), t1 - t + 1e-4);
        vec3  p  = ro + rd * (t + dt * jitter);
        float hh = length(p) - 1.0;
        vec3  c  = mix(vec3(1.0, 0.72, 0.45), vec3(1.0, 0.86, 0.72), smoothstep(0.8, 2.5, hh));
        acc += c * coronaDensity(p) * dt;
        t += dt;
    }
    return acc * CORONA_STRENGTH;
}


// =============================================================================
//  LOOP MARCH
// -----------------------------------------------------------------------------
//  For each loop, intersect the ray with that loop's bounding sphere and march
//  only that short segment (stopping at the surface). Emission adds; density
//  also absorbs, so loops in front of the disk read as dark filaments while
//  loops against space glow — the way H-alpha prominences behave.
// =============================================================================

vec3 marchLoops(vec3 ro, vec3 rd, float tStop, float jitter, out float tau) {
    vec3 acc = vec3(0.0);
    tau = 0.0;
    for (int i = 0; i < LOOP_COUNT; i++) {
        Loop L = getLoop(i, gT);
        if (L.env < 0.01) continue;
        vec3  bc = L.c * (1.0 + L.H * 0.45);
        float br = max(L.s, L.H * 0.6) + L.w * 8.0 + 0.04;
        vec2  tb = sphereIntersect(ro, rd, bc, br);
        if (tb.x > tb.y || tb.y < 0.0) continue;
        float t0 = max(tb.x, 0.0), t1 = min(tb.y, tStop);
        if (t1 <= t0) continue;

        float dt = (t1 - t0) / float(LOOP_STEPS);
        float heat = L.flare * FLARE_STRENGTH;
        vec3  emis = loopColor(heat);
        for (int j = 0; j < LOOP_STEPS; j++) {
            vec3 p = ro + rd * (t0 + (float(j) + jitter) * dt);
            if (dot(p, p) < 1.0) continue;
            float g;
            float d = loopDensity(L, p, i < 2 ? 3 : 2, g);
            acc += emis * (d * (1.0 + heat * 10.0) + g * heat * 1.2 * L.env) * dt / L.w * 0.7;
            tau += d * dt / L.w * LOOP_ABSORB;
        }
    }
    return acc * LOOP_BRIGHTNESS;
}


// =============================================================================
//  BACKGROUND — emission nebula + stars
// =============================================================================

vec3 starLayer(vec3 rd, float scale, float pixAngle) {
    vec3 p = rd * scale, id = floor(p), f = p - id;
    if (hash13(id + 11.0) > STAR_DENSITY) return vec3(0.0);
    vec3  c   = 0.25 + 0.5 * hash33(id);
    float d   = length(f - c);
    float sig = max(0.05, pixAngle * scale * 0.7);
    float mag = pow(hash13(id + 3.7), 5.0);
    vec3  col = mix(vec3(1.0, 0.85, 0.7), vec3(0.75, 0.85, 1.0), hash13(id + 9.1));
    return col * mag * exp(-d * d / (2.0 * sig * sig));
}

vec3 background(vec3 rd, float pixAngle) {
    // Nebula: warped FBM. H-alpha red emission, faint O-III teal, dark dust lanes.
    vec3  q    = rd * 1.6 + vec3(4.0, 1.0, 7.0);
    float warp = fbm(q * 1.4, 3);
    float neb  = fbm(q * 2.2 + warp * 1.8, 5);
    float hyd  = smoothstep(0.42, 0.78, neb);
    float oxy  = smoothstep(0.50, 0.82, fbm(q * 2.8 + warp * 1.2 + 9.0, 4));
    float dust = smoothstep(0.48, 0.70, fbm(q * 4.0 + warp + 20.0, 4));
    vec3  col  = vec3(0.60, 0.08, 0.10) * hyd + vec3(0.06, 0.26, 0.32) * oxy * 0.7
               + vec3(0.10, 0.08, 0.16) * smoothstep(0.3, 0.7, neb) * 0.4;
    col *= (1.0 - 0.8 * dust) * NEBULA_STRENGTH;
    vec3 stars = starLayer(rd, 170.0, pixAngle) + starLayer(rd, 330.0, pixAngle) * 0.6;
    col += stars * STAR_BRIGHTNESS * (1.0 - 0.6 * dust);
    return col;
}


// =============================================================================
//  CAMERA
// -----------------------------------------------------------------------------
//  Each shot returns an origin, a look-at target and a vertical FOV.
//    1  FILL    close to the sun, the surface covers the whole frame; slow drift
//    2  LIMB    orbits slowly while framing the edge: surface + prominences + space
//    3  SCAN    skims low over the surface along a wandering path
//    4  WHOLE   locked off, the full disk with corona and nebula
//  0  AUTO cycles 4 → 2 → 1 → 3 with long eased glides between shots.
//  Switching shots by hand also glides (MODE_BLEND seconds) instead of cutting.
// =============================================================================

struct Cam { vec3 ro; vec3 ta; float fov; };

vec3 sph(float yaw, float pitch) {
    return vec3(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch));
}

// Smooth wandering point on the sphere for the scan shot.
vec3 scanPath(float t) {
    t *= SCAN_SPEED;
    return normalize(vec3(0.60 * sin(t * 0.061) + 0.25 * sin(t * 0.137 + 1.7),
                          0.42 * sin(t * 0.049 + 0.6) + 0.18 * sin(t * 0.113 + 2.9),
                          1.0));
}

Cam shot(int m, float t) {
    Cam c;
    if (m == 1) {                                   // FILL
        vec3 d = sph(0.28 * sin(t * 0.031), 0.2 * sin(t * 0.023 + 1.0));
        c.ro = d * 1.32;  c.ta = d * 0.2;  c.fov = 50.0;
    } else if (m == 2) {                            // LIMB
        // Orbit around the axis of the main prominence, so it always stands
        // on the visible edge while the view around it slowly changes.
        float D = 2.3;
        vec3 u  = HERO_DIR;
        vec3 d0 = normalize(vec3(0.0, 0.0, 1.0) - u * u.z);   // face-on to the arch
        vec3 d  = rotateAxis(d0, u, 0.75 * sin(t * 0.019));  // swing toward edge-on and back
        vec3 side = normalize(cross(u, d));
        d = normalize(d + side * 0.12 * sin(t * 0.027 + 1.0));   // slight drift along the limb
        vec3 uP = normalize(u - d * dot(u, d));
        vec3 limb = d / D + uP * sqrt(1.0 - 1.0 / (D * D));
        c.ro = d * D;  c.ta = limb + uP * 0.1;  c.fov = 34.0;
    } else if (m == 3) {                            // SCAN
        vec3 n  = scanPath(t);
        vec3 fwd = normalize(scanPath(t + 1.5) - n);
        c.ro = n * (1.0 + SCAN_ALTITUDE);
        c.ta = normalize(n + fwd * 0.32);
        c.fov = 55.0;
    } else {                                        // WHOLE
        c.ro = vec3(0.0, 0.0, 3.9);  c.ta = vec3(0.0);  c.fov = 45.0;
    }
    return c;
}

Cam blendCam(Cam a, Cam b, float w) {
    w = w * w * (3.0 - 2.0 * w);                    // extra ease on top of smoothstep
    Cam c;
    c.ro  = mix(a.ro, b.ro, w);
    c.ro  = normalize(c.ro) * max(length(c.ro), 1.12);   // never pass through the sun
    c.ta  = mix(a.ta, b.ta, w);
    c.fov = mix(a.fov, b.fov, w);
    return c;
}

Cam autoShot(float t) {
    int seq[4] = int[4](4, 2, 1, 3);
    float k = floor(t / AUTO_SHOT_LENGTH);
    float local = t - k * AUTO_SHOT_LENGTH;
    int a = seq[int(mod(k, 4.0))], b = seq[int(mod(k + 1.0, 4.0))];
    float w = smoothstep(AUTO_SHOT_LENGTH - AUTO_BLEND, AUTO_SHOT_LENGTH, local);
    return blendCam(shot(a, t), shot(b, t), w);
}

Cam getShot(int m, float t) {
    if (m == 0) return autoShot(t);
    return shot(m, t);
}

mat3 lookAt(vec3 ro, vec3 ta) {
    vec3 f = normalize(ta - ro);
    vec3 r = normalize(cross(f, vec3(0, 1, 0)));
    return mat3(r, cross(r, f), f);
}

vec3 acesFilm(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}


// =============================================================================
//  MAIN
// =============================================================================

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    gT = iTime * TIME_SCALE;

    // ---- Camera (with glide between shots) -----------------------------------
    float wMode = smoothstep(0.0, MODE_BLEND, iTime - iModeTime);
    Cam cam = blendCam(getShot(iPrevCameraMode, gT), getShot(iCameraMode, gT), wMode);

    if (iMouse.z > 0.0) {                           // drag = orbit around the sun
        vec2 m = (iMouse.xy / iResolution.xy - 0.5) * vec2(2.4, 1.2);
        cam.ro = rotateAxis(cam.ro, vec3(0, 1, 0), -m.x);
        cam.ta = rotateAxis(cam.ta, vec3(0, 1, 0), -m.x);
        vec3 side = normalize(cross(vec3(0, 1, 0), cam.ro));
        cam.ro = rotateAxis(cam.ro, side, m.y);
        cam.ta = rotateAxis(cam.ta, side, m.y);
    }

    vec2  uv    = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
    float focal = 0.5 / tan(radians(cam.fov) * 0.5);
    mat3  basisM = lookAt(cam.ro, cam.ta);
    vec3  rd    = normalize(basisM * vec3(uv, focal));
    float pixAngle = 1.0 / (iResolution.y * focal);

    // Sun-local frame (optional rigid rotation).
    vec3 ro = rotateAxis(cam.ro, vec3(0, 1, 0), -gT * SUN_ROTATION);
    rd      = rotateAxis(rd,     vec3(0, 1, 0), -gT * SUN_ROTATION);

    float jitter = hash13(vec3(fragCoord, fract(gT) * 53.0));

    // ---- Surface ---------------------------------------------------------------
    vec2 hit = sphereIntersect(ro, rd, vec3(0.0), 1.0);
    bool onSun = hit.x < hit.y && hit.x > 0.0;
    float tSurf = onSun ? hit.x : 1e9;

    vec3 col;
    if (onSun) {
        vec3  n  = normalize(ro + rd * tSurf);
        float mu = max(dot(n, -rd), 0.0);
        float fw = pixAngle * tSurf / max(mu, 0.2);
        float heat;
        col = shadeSurface(n, mu, fw, heat);
        // Chromosphere seen edge-on just inside the limb.
        col += vec3(1.0, 0.28, 0.08) * exp(-mu * 22.0) * 0.35 * CHROMO_STRENGTH;
    } else {
        col = background(rd, pixAngle);
    }

    // ---- Chromosphere rim + spicules (analytic, outside the limb) -------------
    float tc = dot(-ro, rd);
    vec3  cp = ro + rd * tc;
    float b  = length(cp);
    if (!onSun && tc > 0.0) {
        vec3  cd   = cp / b;
        float spic = noise3(cd * 160.0 + vec3(0.0, 0.0, gT * 0.2)) * noise3(cd * 60.0 + 4.0);
        float hgt  = 0.006 + 0.016 * spic;                     // spicule height varies
        float rim  = exp(-(b - 1.0) / hgt) * (0.5 + 0.7 * spic);
        col += vec3(1.0, 0.2, 0.05) * rim * 1.3 * CHROMO_STRENGTH;
    }

    // ---- Corona ---------------------------------------------------------------------
    col += marchCorona(ro, rd, tSurf, jitter);

    // ---- Loops / prominences / flares (absorb, then emit) -----------------------------
    float tau;
    vec3 loops = marchLoops(ro, rd, tSurf, jitter, tau);
    col = col * exp(-tau) + loops;

    // ---- Lens glow around the disk --------------------------------------------------
    float sunAng = asin(clamp(1.0 / length(ro), 0.0, 1.0));
    float ang    = acos(clamp(dot(rd, normalize(-ro)), -1.0, 1.0));
    float outside = max(ang - sunAng, 0.0) / sunAng;
    col += vec3(1.0, 0.55, 0.25) * GLOW_STRENGTH * (exp(-outside * 9.0) * 0.6 + exp(-outside * 1.6) * 0.12)
         * (onSun ? 0.0 : 1.0);

    // ---- Output ------------------------------------------------------------------------
    col *= EXPOSURE;
    col  = acesFilm(col);
    col  = pow(col, vec3(1.0 / GAMMA));
    col += (hash13(vec3(fragCoord, 7.0)) - 0.5) / 255.0;
    fragColor = vec4(col, 1.0);
}

// ---- HOST FOOTER (remove for Shadertoy) -------------------------------------
void main() { mainImage(fragColor_out, gl_FragCoord.xy); }
// ---- END HOST FOOTER --------------------------------------------------------
