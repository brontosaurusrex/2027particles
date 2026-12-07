# 2027 Particles

A local 3D editor for drawing emitters, animating golden debris, and exporting PNG, SVG, and MOV files.

```sh
npm ci
npm run dev
```

Open the Local URL printed by Vite. Three.js uses WebGPU when available and falls back to WebGL 2. Add `?renderer=webgl` to exercise the fallback. Use `npm run build` for a static build and `npm run preview` to serve it locally.

Choose Line, Outline, or Area and drag on the work plane. Change the plane or offset before drawing. Use the emitter inspector to change its position, rotation, and emission. Orbit mode lets you drag to orbit, scroll to zoom, and right-drag to pan.

Choose Camera plane to draw flat to the current view. At zero offset the plane passes through the orbit target. Positive offsets bring it toward the camera. The finished emitter stays in its 3D position and orientation as you orbit.

In Outline or Area mode, choose Circle or Rectangle and drag outward from the center. Hold Shift while drawing a rectangle to make it square. Outline emits around the perimeter. Area emits across the filled shape.

To reposition an emitter, select it, click Move, and drag in the viewport. Its guide follows the pointer while you drag. Release to apply the new position, or press Escape to cancel.

Choose Curve in Line, Outline, or Area mode. Click to place points on the drawing plane. Use Finish curve or Enter to commit it. Backspace removes the last point while drawing, and Escape cancels the curve.

Select a curve emitter and click **Edit curve** to drag its control points or adjust **Curvature** from 0% for straight segments to 100% for the default smooth spline. Turn on **Add points** and click each location, or Shift-click to insert a single point. New points go after the selection or start on the nearest segment. Turn off **Add points** to switch back to dragging. Use **Remove point** or Delete to remove the selected point. Click **Apply curve** to update the emitter or press Escape to cancel. A curve can have up to 300 control points.

Under **Preview**, turn on **Curve-only preview while drawing or editing** to pause particle rendering and hide the other emitter guides while working on a curve. The full preview returns when you finish or cancel. The setting saves with the project.

Save project downloads a JSON file with the emitters, camera, forces, trail and blur settings, drawing plane, timeline and export preferences. Load project restores that file in the editor. Project slots hold the same full scene in 20 named slots in your browser. Export all slots downloads one JSON backup of every saved slot. Import all slots preserves the slot numbers and names, and asks before replacing any of those slots. Use Rename to change a slot's name while keeping its saved scene.

The editor automatically resumes the working scene and the inspector's open sections when you reopen it in the same browser profile. Copy share link opens the complete project in any browser that can reach the editor. Link creation is limited to 8,000 characters. Use the JSON file for larger projects.

Select an emitter and use Solo to isolate it or Mute to hide it. Duplicate emitter copies its geometry, transform, and settings into a new editable emitter. Solo temporarily overrides mute. The preview and all exports show the same emitters. When exporting an isolated emitter, the filename includes its emitter number so you can keep each layer separate.

Collapse Particle settings under Emitters to hide the particle sliders. Right-click a slider to reset it to its default value.

Use Fullscreen or press F for a clean animation preview. Drag to orbit or scroll to zoom. Press Space to play or pause and Escape to return to the editor.

Auto preview uses lightweight silhouettes for tiny trail particles during playback. Paused frames, Full resolution, and exports use the 3D meshes.

Under Preview, choose Auto to adapt resolution during playback or Full resolution to use native display pixels up to 3840 × 2160. Frame rate controls playback, the timeline frame count, and PNG export. The default ten seconds is 250 frames at 25 fps or 500 frames at 50 fps. Click the end-frame number beside the playhead readout to set the timeline length in frames at the current rate.

Under Preview, use Load reference image to trace a picture. It fits inside the frame and stays fixed to the screen as you orbit. Reference darkening adjusts the black tint. The image stays in the current tab and is excluded from fullscreen playback, project saves, and exports.

Each emitter has its own launch Speed variation up to 200% and Launch spread. Birth scatter varies the birth position in a sphere around the emitter. Welding sparks adds tiny sparks at the same birth points with one-third of the standard particle lifetime. Set spread to 0% for a tight jet, 100% for the default spread, or up to 200% for a wider spray.

Drag the points on the Lifetime brightness curve or enter brightness percentages at the five ages. Brightness variation makes individual particles and sparks dimmer or brighter across the whole curve. Particles become more transparent near the end of their lives.

Sparkle amount controls how many particles and burst sparks can briefly flash with a star-shaped glint. Glints vary in size from particle to particle. The default is 0%, including for older projects that lack a saved sparkle amount.

Every emitter uses a mix of hearts, stars, snowflakes, solid circles, plus signs, sparkles, flowers, lightning bolts, diamonds, triangles, and crescents. The 3D shapes in the mix are a faceted star, a sphere, a torus, a hexagonal crystal, and a tetrahedron.

Rotation speed sets the tumble rate in degrees per second. Rotation variation spreads that rate above and below the selected speed. Set speed to 0°/s to hold each particle's starting orientation.
Particle trails take their rotation speed from the head particle. The rate falls from 3× at the head to 0.1× at the trail tip.

Each emitter can set a base particle lifetime of up to 60 seconds. Lifetime variation gives particles a spread around the selected Lifetime. At 0%, particles have the same starting lifetime. The 28% default preserves the original spread.

Split chance gives each particle a chance to burst once partway through its life. Burst size variation increases the spread in 3D and raises the spark count from six at 0% to a random 16–32 at 100% when the particle pool has room. Burst sparks use the emitter palette and hue variation.

Chip size can be set from 0.001 to 0.3. Size variation controls the spread around that size. Set it to 0% for equal-sized chips, 100% for the default mix, or up to 150% for a wider mix.

Choose Original, Ferrari Red / Fir Green / Gold, or Silver / Ferrari Red / Fir Green per emitter. Each particle and burst spark picks a base color from its palette. Hue variation shifts that color, and the particle keeps the same color in its glint and trail.

Lines and outlines emit from the moving tip as they draw in. Set Draw speed to 25%/s for a four-second reveal, or to 0%/s for continuous emission along the whole stroke. Use Draw direction to run a line forward or reverse, or trace an outline clockwise or counterclockwise as seen from the front of the emitter.

Use Smoothing on a line or outline to round its corners. New emitters start with the most recently drawn emitter's settings. An old emitter preset opens in a starter scene, where it can be saved as a full project.

Export SVG frame saves the current camera and timeline frame as editable paths and gradients with a transparent background. The SVG includes the chips, glints, and motion trails. Use PNG or MOV export for lens blur and shutter blur.

Print PNG renders the current frame as a 3840 × 2160 PNG with a transparent or black background, with 300 ppi metadata, depth of field, and shutter blur. At 300 ppi, the full 16:9 frame prints at approximately 32.5 × 18.3 cm.

When depth of field is enabled, export dialogs offer Match preview, Export quality at 24 samples, and High DOF quality at 48 lens samples. High DOF quality uses two lens positions at each of the same shutter sample times and takes longer to render.

Under Camera, Bokeh shape controls the profile of out-of-focus highlights. Round is the default. Soft round fades at the edge, Hexagonal gives bright highlights six sides, and Oval stretches them vertically. Under FX, raise Bloom from 0 to add a glow around bright particles and trails in preview and raster exports.

Bloom threshold sets the brightness where the halo starts. Higher values limit glow to brighter highlights. The halo fades in gradually above this threshold, and very bright flashes have a softer glow.

New scenes use Winter HDRI, rounded chip edges, metalness 1, roughness 0.05, and screen-space reflections where supported.

For PNG sequences and MOV, set **Render scale** to **150% (supersampled)** to render at 2880 × 1620 and downsample to 1920 × 1080. This can smooth fine edges on moving particles and trails at the cost of longer exports. The default is 100%.

In **Export animation**, set the inclusive **In** and **Out** frames with the sliders or number fields. The range saves with the project and PNG filenames keep their timeline frame numbers. The export preview shows the first and final frames and refreshes about every half second during PNG exports and every ten seconds during CineForm exports.

Animation exports overlap rendering with encoding and writing. The GPU frames in flight setting lets WebGPU keep 1–16 frames queued while waiting for pixels, with 2 as the default. Higher counts use more memory. The Export time row shows elapsed time in `HH:MM:SS` during export and keeps the total visible when it finishes.
The blur accumulation pass can skip empty parts of the frame during export when screen-space reflections are off.

Rendered exports get a shared, per-browser number such as `2027particles_001.zip`. The number follows the existing project, frame, or emitter name. Individual images inside a PNG sequence keep their frame numbers.

A short chime plays when a rendered export is ready.

Increase Air drag under Forces to slow particles throughout their flight and keep wind and turbulence from carrying them as far.

Attract / repel combines the force from all emitter shapes by default. Positive values pull particles toward the shapes, negative values push them away, and zero switches the force off. Inside a filled area, particles are pulled toward or pushed away from its plane. Use **Attract / repel source** to choose a single emitter. Mute and Solo affect visibility while the source setting controls the force. Older projects with an active force keep their saved emitter as the source. 3D flow noise adds a smooth force that changes across space and time. Both controls default to zero and save with the project.

Force variation changes Attract / repel strength by position on each source shape. At 0% it applies uniformly. Higher values create fixed patterns of stronger and weaker patches that move with the emitters. The slider saves with the project.

Under **Forces → Collisions**, enable **Particle collisions** to make particles interact using collision spheres based on their sizes. **Bounce** sets the rebound from 0% to 100% and defaults to 50%. Trails follow the resulting motion. Collisions default to off and the settings save with the project.

Under Forces → Shockwave, use Place center and click the current drawing plane to position and enable the wave. Set Fire time in seconds or copy the current playhead time, then adjust Expansion speed and Kick. The expanding sphere pushes each particle outward once as it passes, including sparks born by a split. The center marker is visible in the paused editor. The settings are saved with the project, and older projects open with the shockwave disabled.

The 25–200 mm full-frame focal length control moves the camera along its viewing axis to keep the orbit target at the same apparent size. Focus distance sets the sharp plane independently of the camera position. Click the Focus distance label, then click a particle in the paused preview to set a fixed focus distance for the animation. Press Escape to cancel. Depth of field softens particles away from the focus plane.

Shutter angle controls exposure as a fraction of a frame. At 90° the exposure is 5 ms at 50 fps or 10 ms at 25 fps. Export animation can create a ZIP of 1920 × 1080 PNGs with a transparent, black, or winter background. A browser with a save picker can write directly to the selected file. Otherwise the editor starts the download when the archive is ready and keeps **Download ZIP** available as a fallback.

Trail length extends each emitter’s trail up to six seconds. Set **Trail style** to **Particles** for miniature chips spaced irregularly along the particle's path. **Ribbon** is the default for existing projects. Trail width scales the ribbon thickness or particle size from 0% to 300%. Trail only hides the chips and glints. Trail length variation gives individual particles shorter and longer trails around the selected length. At 100% variation, a trail can last up to twice that length. Trail width variation sets how much the width varies between particles. SVG exports use editable Bézier paths for ribbons and shaded vector shapes for the trail particles.

The Noise panel sets the rate and detail for three smooth time-varying channels. Use Noise beside a parameter to select a channel and set its amount as a percentage of the parameter’s range. The thumb sets the base value and the readout shows the effective value. Noise follows the timeline during playback, scrubbing, and export.

Click **L** beside a parameter slider to edit a curve in the slider’s own units. Size, color variation, sparkle, rotation, and trails can change from birth to death. Emission, forces, camera, and other shared settings follow the animation timeline. A curve overrides the base slider and its noise assignment until you clear it. Curves save with the project and apply to exports.

The Material panel sets metalness and roughness globally for all chips. Reflection lighting switches between the winter panorama and a photographic studio HDRI. Enable **Show HDRI backdrop** in Camera to see the active HDRI behind the particles. Rounded chip edges catch highlights as the particles spin. The lighting and rounded edges are saved with the project and apply to raster exports. SVG exports use simplified vector shading and chip outlines.

Enable **Screen-space reflections (SSR)** to add reflections of nearby visible chips to the selected HDRI lighting in the preview, PNG and MOV exports on browsers with floating-point render targets. The setting is off by default and is saved with the project. 4K PNG export with SSR renders the whole frame together to keep reflections continuous.

Export animation also offers **CineForm MOV** at 1920 × 1080 with a black background and Rec.709 SDR color. The browser encodes the movie locally and starts the download when it is ready. **Download MOV** is available as a fallback. The movie file name starts with the loaded or saved slot name and can be edited before export. Existing projects with ProRes selected open with CineForm selected. Black PNGs use the same composition as Preview on black and carry an sRGB tag.

The CineForm exporter embeds the complete editable scene by default, including muted emitters. Clear **Embed project JSON** to export a video without the scene. Use **Load project** and select the original MOV to reopen the scene. Other tools can drop the attachment when editing or re-encoding the video.

The MOV encoder uses [FFmpeg 7.1.2](https://ffmpeg.org/releases/ffmpeg-7.1.2.tar.xz) under the [LGPL](public/video/FFmpeg-LGPL-2.1.txt). Rebuild the browser module with Emscripten 4.0.20 and `scripts/build-movie-encoder.sh`.

Particle contours come from [Noto Sans Symbols 2](https://github.com/google/fonts/tree/7b6724ac7ececc713e9ba93af309f7520c9a80a3/ofl/notosanssymbols2) under the [SIL Open Font License](public/licenses/NotoSansSymbols2-OFL.txt). To regenerate them from the source TTF, run `uv run --no-project --with fonttools python scripts/extract-particle-glyphs.py NotoSansSymbols2-Regular.ttf > src/particle-glyphs.json`. The faceted 3D star is built from geometry and exports as shaded SVG faces.

The HDRI environments are [Snowy Field by Andreas Mischok](https://polyhaven.com/a/snowy_field) and [Studio Small 03 by Greg Zaal](https://polyhaven.com/a/studio_small_03), distributed under CC0.
