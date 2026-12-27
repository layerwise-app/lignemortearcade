struct Material {
  base:vec4f,
  state:vec4f,
  channels:vec4f,
  // Emergency light level, barrier paint, secondary metalness, rubber scuff mask.
  circuit:vec4f
}
@group(1) @binding(0) var<storage,read> materials:array<Material>;
@group(1) @binding(1) var color1k:texture_2d_array<f32>;
@group(1) @binding(2) var norm1k:texture_2d_array<f32>;
@group(1) @binding(3) var color512:texture_2d_array<f32>;
@group(1) @binding(4) var norm512:texture_2d_array<f32>;
@group(1) @binding(5) var prints:texture_2d_array<f32>;
@group(1) @binding(6) var bake:texture_2d<f32>;

@group(1) @binding(7) var pigment:texture_2d_array<f32>;
@group(1) @binding(8) var relief:texture_2d_array<f32>;

