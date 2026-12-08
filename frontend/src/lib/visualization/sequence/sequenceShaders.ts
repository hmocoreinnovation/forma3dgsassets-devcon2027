import * as T from "three";

/*
 * Shader programs of the Geco-Siemens construction-sequence studio, ported unchanged from the DevCon sequence viewer
 * (C:/LECG/Devcon/sequence-viewer/src: studio.js program(), ray-shadow.js raySun(), surfaces.js projectSurface(),
 * appearance.js finishes). The reveal shader reads each element's step from `sequenceData` (one texel per element slot);
 * the ray shader traces sun visibility and one-bounce sky light through the baked BVH textures.
 */

export const REVEAL_SECONDS = 0.28;

export type Finish = { color: number; roughness: number; metalness: number; opacity?: number };
export const FINISHES: Record<string, Finish> = {
  glass: { color: 0x87aeb9, roughness: 0.085, metalness: 0.14, opacity: 0.55 },
  cladding: { color: 0xbfc4c3, roughness: 0.38, metalness: 0.26 },
  steel: { color: 0x8f9b9e, roughness: 0.38, metalness: 0.64 },
  roof: { color: 0xbbc1c1, roughness: 0.52, metalness: 0.33 },
  concrete: { color: 0xc4beb0, roughness: 0.92, metalness: 0 },
  asphalt: { color: 0x55595a, roughness: 0.98, metalness: 0 },
  earth: { color: 0x8e846b, roughness: 1, metalness: 0 },
  vegetation: { color: 0x788963, roughness: 0.91, metalness: 0 },
  timber: { color: 0xad8a61, roughness: 0.73, metalness: 0 },
  general: { color: 0xc1c4bf, roughness: 0.67, metalness: 0.055 },
  paving: { color: 0xb6afa1, roughness: 0.84, metalness: 0 },
};

export function standardMaterial(type: string, map: T.Texture | null = null): T.MeshStandardMaterial {
  const finish = FINISHES[type] || FINISHES.general;
  const opacity = finish.opacity || 1;
  return new T.MeshStandardMaterial({
    roughness: finish.roughness,
    metalness: finish.metalness,
    vertexColors: true,
    map,
    side: T.DoubleSide,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity === 1,
    polygonOffset: type === "earth",
    polygonOffsetFactor: type === "earth" ? 0.7 : 0,
    polygonOffsetUnits: type === "earth" ? 8 : 0,
    envMapIntensity: type === "glass" ? 1.3 : 0.8,
  });
}

/** Uniforms of one projected surface (tileable CC0 texture pair). */
export type Surface = { paving?: boolean; [uniform: string]: unknown };

export function projectSurface(shader: T.WebGLProgramParametersWithUniforms, surface: Surface) {
  const { paving = false, ...uniforms } = surface;
  Object.assign(shader.uniforms, uniforms as Record<string, T.IUniform>);
  shader.fragmentShader =
    `uniform sampler2D tileMap,tileNormal;
    uniform float tileRepeat,tileStrength,organic;
    uniform vec3 tileMean;
    float fieldNoise(vec2 p){
      vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
      vec4 x=vec4(dot(i,vec2(127.1,311.7)))+vec4(0.,127.1,311.7,438.8);
      vec4 n=fract(sin(x)*43758.5453);
      return mix(mix(n.x,n.y,f.x),mix(n.z,n.w,f.x),f.y);
    }
  ` +
    shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        `
    #include <color_fragment>
    vec3 wp=cameraPosition-vViewPosition*mat3(viewMatrix);
    vec3 facet=abs(cross(dFdx(wp),dFdy(wp)));
    vec2 planeUV=facet.y>max(facet.x,facet.z)?wp.xz:facet.x>facet.z?wp.zy:wp.xy;
    vec2 repeatUV=planeUV/tileRepeat;
    float field=fieldNoise(planeUV*.033)*.36+fieldNoise(planeUV*.0081)*.40+fieldNoise(planeUV*.117)*.24;
    repeatUV+=organic*vec2(fieldNoise(planeUV*.017),fieldNoise(planeUV*.023+17.))*1.9;
    vec3 tile=texture2D(tileMap,repeatUV).rgb;
    vec2 rotated=mat2(.82,.572,-.572,.82)*repeatUV*.63+vec2(2.17,7.6);
    tile=mix(tile,texture2D(tileMap,rotated).rgb,organic*.45)/max(tileMean,vec3(.008));
    float tileLuma=dot(tile*tileMean,vec3(.2126,.7152,.0722))/dot(tileMean,vec3(.2126,.7152,.0722));
    tile=mix(tile,vec3(tileLuma),organic*.94);
    float detailWeight=mix(1.,1.-smoothstep(40.,370.,length(vViewPosition))*.88,organic);
    diffuseColor.rgb*=mix(vec3(1.),clamp(tile,vec3(.28),vec3(2.7)),tileStrength*detailWeight)*(1.+(field-.5)*.66*tileStrength);
    ${
      paving
        ? `if(facet.y>max(facet.x,facet.z)){
      vec2 grid=wp.xz/4.5,footprint=max(fwidth(grid),vec2(.0001));
      vec2 d=abs(fract(grid+.5)-.5);
      vec2 joint=1.-smoothstep(vec2(.0018),vec2(.0018)+footprint,d);
      float seam=max(joint.x*min(1.,.004/footprint.x),joint.y*min(1.,.004/footprint.y));
      float panel=fieldNoise(floor(grid+.5)+.37);
      diffuseColor.rgb*=1.+.055*(panel-.5)-.36*seam;
    }`
        : ""
    }
  `
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
    #include <normal_fragment_maps>
    vec3 dp1=dFdx(-vViewPosition),dp2=dFdy(-vViewPosition);
    vec2 duv1=dFdx(repeatUV),duv2=dFdy(repeatUV);
    vec3 T1=cross(dp2,normal)*duv1.x+cross(normal,dp1)*duv2.x;
    vec3 B1=cross(dp2,normal)*duv1.y+cross(normal,dp1)*duv2.y;
    float len=max(dot(T1,T1),dot(B1,B1));
    vec2 micro=texture2D(tileNormal,repeatUV).xy*2.-1.;
    normal=normalize(normal+tileStrength*detailWeight*.42*(T1*micro.x+B1*micro.y)*inversesqrt(max(len,1e-12)));
  `
      );
}

const RAY_SHADER = `
uniform sampler2D rayNodes, rayTriangles, rayInstances, sequenceData;
uniform float lastStep, textureWidth, rayBias, rayMix;
uniform int rayRoot;
uniform bool rayActive;
vec4 rayRead(sampler2D tex,int i){
  int w=textureSize(tex,0).x;
  return texelFetch(tex,ivec2(i%w,i/w),0);
}
vec3 rayInverse(vec3 d){return vec3(abs(d.x)<1e-15?1e15:1.0/d.x,abs(d.y)<1e-15?1e15:1.0/d.y,abs(d.z)<1e-15?1e15:1.0/d.z);}
bool hitBox(vec3 o,vec3 id,vec3 a,vec3 b,float limit){
  vec3 t0=(a-o)*id,t1=(b-o)*id,lo=min(t0,t1),hi=max(t0,t1);
  return max(0.0,max(lo.x,max(lo.y,lo.z)))<=min(limit,min(hi.x,min(hi.y,hi.z)));
}
bool hitMesh(int root,vec3 o,vec3 d,bool first,inout float limit,out vec3 facing){
  vec3 id=rayInverse(d);bool found=false;
  int end=int(rayRead(rayNodes,root+1).w),n=root;
  while(n<end){
    vec4 a=rayRead(rayNodes,n),b=rayRead(rayNodes,n+1);
    if(!hitBox(o,id,a.xyz,b.xyz,limit)){n=int(b.w);continue;}
    n+=2;
    if(a.w<0.0)continue;
    int triStart=int(a.w),count=int(rayRead(rayTriangles,triStart).w);
    for(int i=0;i<6;i++){
      if(i>=count)break;
      int t=triStart+i*3;
      vec3 v=rayRead(rayTriangles,t).xyz,e1=rayRead(rayTriangles,t+1).xyz,e2=rayRead(rayTriangles,t+2).xyz;
      vec3 p=cross(d,e2),s=o-v;
      float det=dot(e1,p);
      if(abs(det)<1e-12)continue;
      float u=dot(s,p)/det;
      if(u<0. || u>1.)continue;
      vec3 q=cross(s,e1);
      float v2=dot(d,q)/det;
      float distance=dot(e2,q)/det;
      if(v2>=0. && u+v2<=1. && distance>0. && distance<limit){
        if(first)return true;
        found=true;limit=distance;facing=cross(e1,e2);
      }
    }
  }
  return found;
}
bool sceneHit(vec3 o,vec3 d,float limit,bool first,out vec3 bounce){
  vec3 id=rayInverse(d);bool found=false;
  int n=rayRoot,end=int(rayRead(rayNodes,rayRoot+1).w);
  while(n<end){
    vec4 a=rayRead(rayNodes,n),b=rayRead(rayNodes,n+1);
    if(!hitBox(o,id,a.xyz,b.xyz,limit)){n=int(b.w);continue;}
    n+=2;
    if(a.w<0.0)continue;
    int j=int(a.w);vec4 meta=rayRead(rayInstances,j+3);
    int slot=int(meta.y),w=int(textureWidth);
    if(texelFetch(sequenceData,ivec2(slot%w,slot/w),0).r>lastStep)continue;
    vec4 x=rayRead(rayInstances,j),y=rayRead(rayInstances,j+1),z=rayRead(rayInstances,j+2);
    vec4 ro=vec4(o,1.),rd=vec4(d,0.);
    vec3 face;
    if(hitMesh(int(meta.x),vec3(dot(x,ro),dot(y,ro),dot(z,ro)),vec3(dot(x,rd),dot(y,rd),dot(z,rd)),first,limit,face)){
      if(first)return true;
      found=true;
      vec3 n=normalize(x.xyz*face.x+y.xyz*face.y+z.xyz*face.z);
      if(dot(n,d)>0.)n=-n;
      uint rgb=uint(meta.z);
      vec3 albedo=pow(vec3(float((rgb>>16u)&255u),float((rgb>>8u)&255u),float(rgb&255u))/255.,vec3(2.2));
      bounce=albedo*(.31+.82*max(dot(n,raySunDirection),0.));
    }
  }
  return found;
}
float rayVisibility(vec3 o,vec3 d,float limit){vec3 unused;return sceneHit(o,d,limit,true,unused)?0.:1.;}`;

/** Replace the sun's shadow factor with traced visibility, keeping Three's BRDF, sky fill and reflection probes. */
export function raySun(shader: T.WebGLProgramParametersWithUniforms, uniforms: Record<string, T.IUniform>, reflective = false) {
  Object.assign(shader.uniforms, uniforms);
  shader.fragmentShader = "uniform vec3 raySunDirection;\n" + RAY_SHADER + "\n" + shader.fragmentShader;
  const lights = T.ShaderChunk.lights_fragment_begin;
  const target = /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \][^;]+;/;
  if (!target.test(lights)) throw Error("Unsupported Three.js directional lighting chunk.");
  const replacement = `$&
  if(rayActive && directLight.visible && receiveShadow && max(directLight.color.r,max(directLight.color.g,directLight.color.b))>0.01){
    vec3 sunWorld=normalize(directLight.direction * mat3(viewMatrix));
    vec3 nWorld=normalize(geometryNormal * mat3(viewMatrix));
    vec3 worldPoint=cameraPosition-vViewPosition * mat3(viewMatrix);
    vec3 origin=worldPoint+(nWorld+sunWorld)*rayBias;
    vec3 tangent=normalize(cross(sunWorld,vec3(0.,1.,0.)));
    vec3 bitangent=cross(sunWorld,tangent);
    float sunlight=rayVisibility(origin,sunWorld,1e7);
    if(length(vViewPosition)<165.){
      sunlight=(sunlight+rayVisibility(origin,normalize(sunWorld-tangent*.0025+bitangent*.0015),1e7)
                        +rayVisibility(origin,normalize(sunWorld+tangent*.0025-bitangent*.0015),1e7))/3.;
    }
    directLight.color*=mix(1.,sunlight,rayMix);
  }`;
  shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_begin>", lights.replace(target, replacement));
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <aomap_fragment>",
    `#include <aomap_fragment>
    if(rayActive){
      vec3 n=normalize(normal*mat3(viewMatrix));
      vec3 o=cameraPosition-vViewPosition*mat3(viewMatrix)+n*rayBias*1.6;
      vec3 tangent=normalize(cross(n,abs(n.y)<.93?vec3(0,1,0):vec3(1,0,0)));
      vec3 bitangent=cross(n,tangent);
      vec3 indirect=vec3(0.);float openSky=0.;
      int samples=length(vViewPosition)<165.?3:1;
      for(int sampleIndex=0;sampleIndex<3;sampleIndex++){
        if(sampleIndex>=samples)break;
        float az=2.0943951*float(sampleIndex)+.39;
        vec3 direction=normalize(n*.74+.67*(tangent*cos(az)+bitangent*sin(az)));
        vec3 incoming;
        if(sceneHit(o,direction,12.,false,incoming))indirect+=incoming;
        else openSky+=1.;
      }
      reflectedLight.indirectDiffuse*=mix(1.,.40+.60*openSky/float(samples),rayMix);
      reflectedLight.indirectDiffuse+=diffuseColor.rgb*indirect*(rayMix*.285/float(samples));
      reflectedLight.indirectSpecular*=mix(1.,.72+.28*openSky/float(samples),rayMix);
    }`
  );
  if (reflective)
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `
    if(rayActive){
      vec3 n=normalize(normal*mat3(viewMatrix)),eye=normalize(vViewPosition*mat3(viewMatrix));
      vec3 o=cameraPosition-vViewPosition*mat3(viewMatrix)+n*rayBias*1.6,bounce;
      if(sceneHit(o,reflect(-eye,n),450.,false,bounce)){
        float fresnel=.10+.79*pow(1.-max(dot(n,eye),0.),5.);
        outgoingLight=mix(outgoingLight,bounce,fresnel*rayMix);
      }
    }
    #include <opaque_fragment>`
    );
}

/** Reveal + optional ray lighting + procedural/projected surface detail for one material. */
export function program(
  material: T.Material,
  u: Record<string, T.IUniform>,
  receive = false,
  kind = "",
  surface: Surface | null = null,
  traced = false
) {
  const procedural = receive && ["earth", "concrete", "asphalt"].includes(kind);
  material.customProgramCacheKey = () =>
    [receive, traced, traced && kind === "glass", kind === "cladding", surface ? (surface.paving ? "paving" : "tiles") : procedural ? "terrain" : "plain"].join("/");
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader =
      `attribute float elementSlot;
      uniform sampler2D sequenceData,sweepData;
      uniform float textureWidth,lastStep,clock,settledAt;
      varying float revealEdge;
    ` +
      shader.vertexShader.replace(
        "#include <project_vertex>",
        `
      #include <project_vertex>
      int slot=int(elementSlot+0.5), width=int(textureWidth);
      ivec2 address=ivec2(slot%width,slot/width);
      vec3 sequence=texelFetch(sequenceData,address,0).rgb;
      float stamp=abs(sequence.y);
      float amount=sequence.x<=lastStep?1.:0.;
      if(stamp>settledAt && sequence.x<1e8)
        amount=clamp(sequence.z+sign(sequence.y)*max(0.,clock-stamp)/${REVEAL_SECONDS},0.,1.);
      revealEdge=1.;
      if(amount<=0.){revealEdge=-1.;gl_Position=vec4(2.,2.,2.,1.);}
      else if(amount<1.){
        vec4 p=vec4(transformed,1.);
        #ifdef USE_INSTANCING
          p=instanceMatrix*p;
        #endif
        vec4 sweep=texelFetch(sweepData,address,0);
        float along=clamp(dot((modelMatrix*p).xyz,sweep.xyz)+sweep.w,0.,1.);
        revealEdge=smoothstep(0.,1.,amount)-along;
      }
    `
      );
    shader.fragmentShader =
      "varying float revealEdge;\n" +
      shader.fragmentShader.replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif(revealEdge<0.)discard;");
    if (traced) raySun(shader, u, kind === "glass");
    if (kind === "cladding" && receive) {
      // Raised seams on sheet cladding are subpixel in a campus view: fade those frequencies so orbiting cannot moiré.
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <color_fragment>",
          `
        #include <color_fragment>
        vec3 sheetPoint=cameraPosition-vViewPosition*mat3(viewMatrix);
        vec3 sheetFace=normalize(cross(dFdx(sheetPoint),dFdy(sheetPoint)));
        vec3 sheetAxis=abs(sheetFace.y)<.85?normalize(cross(vec3(0,1,0),sheetFace)):vec3(.82,0.,.572);
        float ribCoord=dot(sheetPoint,sheetAxis)/.295;
        float ribWeight=1.-smoothstep(.15,.55,fwidth(ribCoord));
        float ribAngle=ribCoord*6.2831853;
        diffuseColor.rgb*=1.-.055*ribWeight*pow(.5+.5*cos(ribAngle),5.);
      `
        )
        .replace(
          "#include <normal_fragment_maps>",
          `
        #include <normal_fragment_maps>
        normal=normalize(normal+mat3(viewMatrix)*sheetAxis*(.13*sin(ribAngle)*ribWeight));
      `
        );
    }
    if (surface) projectSurface(shader, surface);
    else if (procedural) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <color_fragment>",
        `
        #include <color_fragment>
        vec3 surfacePoint=cameraPosition-vViewPosition*mat3(viewMatrix);
        vec2 p=surfacePoint.xz;
        float broad=.5*sin(p.x*.19+p.y*.09)+.5*sin(p.y*.25-p.x*.12);
        float fine=sin(p.x*5.1+sin(p.y*2.3))*sin(p.y*4.8+p.x*.9);
        float coverage=clamp(1.-length(fwidth(p))*1.5,0.,1.);
        diffuseColor.rgb*=1.+broad*0.045+fine*0.045*coverage;
      `
      );
    }
  };
}
