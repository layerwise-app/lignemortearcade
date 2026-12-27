struct Capsule { base:vec4f, axis:vec4f }
struct ContactGrid {
  bounds:array<vec4f,64>,cells:array<vec2u,1344>,local:array<vec2u,1344>,
  limbs:array<Capsule>
}
fn pop(bits:ptr<function,vec2u>)->u32{
  let word=select(0u,1u,(*bits).x==0u);
  let mask=(*bits)[word];
  (*bits)[word]=mask&(mask-1u);
  return word*32u+firstTrailingBit(mask);
}
fn lightCell(p:vec3f)->u32{
  let bin=min(vec2u(23,55),vec2u(max(vec2f(0),floor((p.xz+vec2f(24,56))*.5))));
  return bin.y*24u+bin.x;
}
