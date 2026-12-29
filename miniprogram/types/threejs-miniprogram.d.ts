declare module "threejs-miniprogram" {
  type ThreeVector = {
    fromArray(array: ArrayLike<number>): ThreeVector;
    set(x: number, y: number, z: number): void;
    x: number;
    y: number;
    z: number;
  };

  export type ThreeObject = {
    add(object: ThreeObject): void;
    castShadow?: boolean;
    frustumCulled?: boolean;
    children?: ThreeObject[];
    clone(): ThreeObject;
    geometry?: ThreeGeometry;
    isMesh?: boolean;
    material?: ThreeMaterial | ThreeMaterial[];
    parent?: ThreeObject | null;
    position: ThreeVector;
    quaternion: ThreeQuaternion;
    receiveShadow?: boolean;
    remove(object: ThreeObject): void;
    rotation: ThreeVector;
    scale: ThreeVector;
    traverse(callback: (object: ThreeObject) => void): void;
    updateMatrixWorld(force?: boolean): void;
    userData: Record<string, unknown>;
    visible?: boolean;
  };

  type ThreeVector2 = { set(x: number, y: number): void; x: number; y: number };

  export type ThreeQuaternion = { fromArray(array: ArrayLike<number>): ThreeQuaternion };

  export type ThreeMatrix4 = {
    compose(position: ThreeVector, quaternion: ThreeQuaternion, scale: ThreeVector): ThreeMatrix4;
    decompose(position: ThreeVector, quaternion: ThreeQuaternion, scale: ThreeVector): void;
    fromArray(array: ArrayLike<number>): ThreeMatrix4;
    multiplyMatrices(a: ThreeMatrix4, b: ThreeMatrix4): ThreeMatrix4;
  };

  export type ThreeBufferAttribute = { readonly isBufferAttribute: true; needsUpdate?: boolean };

  export type ThreeBox3 = {
    getCenter(target: ThreeVector): ThreeVector;
    getSize(target: ThreeVector): ThreeVector;
    max: ThreeVector;
    min: ThreeVector;
    setFromObject(object: ThreeObject): ThreeBox3;
    union(box: ThreeBox3): ThreeBox3;
  };

  export type ThreeBufferGeometry = ThreeGeometry & {
    addAttribute?(name: string, attribute: ThreeBufferAttribute): void;
    setAttribute?(name: string, attribute: ThreeBufferAttribute): void;
    setIndex(attribute: ThreeBufferAttribute): void;
    copy(source: ThreeBufferGeometry): ThreeBufferGeometry;
    maxInstancedCount?: number;
  };

  export type ThreeTexture = {
    anisotropy: number;
    dispose(): void;
    encoding: number;
    flipY: boolean;
    generateMipmaps: boolean;
    magFilter: number;
    minFilter: number;
    needsUpdate: boolean;
    repeat: ThreeVector2;
    wrapS: number;
    wrapT: number;
  };

  export type ThreeTextureLoader = {
    load(
      url: string,
      onLoad?: (texture: ThreeTexture) => void,
      onProgress?: () => void,
      onError?: (error: unknown) => void,
    ): ThreeTexture;
  };

  export type ThreeColor = { setRGB(r: number, g: number, b: number): void };

  export type ThreeLambertMaterial = ThreeMaterial & {
    clone(): ThreeLambertMaterial;
    color: ThreeColor;
    emissive?: { setHex(hex: number): void };
    transparent: boolean;
  };

  export type ThreeStandardMaterial = ThreeMaterial & {
    color: ThreeColor;
    defines: Record<string, string | number>;
    extensions: { derivatives?: boolean };
    map: ThreeTexture | null;
    metalness: number;
    metalnessMap: ThreeTexture | null;
    needsUpdate: boolean;
    normalMap: ThreeTexture | null;
    onBeforeCompile: (shader: {
      vertexShader: string;
      fragmentShader: string;
      uniforms: Record<string, { value: unknown }>;
    }) => void;
    opacity: number;
    roughness: number;
    roughnessMap: ThreeTexture | null;
    transparent: boolean;
  };

  type ThreeShadowCamera = {
    bottom: number;
    far: number;
    left: number;
    near: number;
    right: number;
    top: number;
    updateProjectionMatrix(): void;
  };

  type ThreeLightShadow = {
    bias: number;
    camera: ThreeShadowCamera;
    mapSize: { height: number; width: number };
    radius: number;
  };

  export type ThreeDirectionalLight = ThreeObject & {
    castShadow: boolean;
    shadow: ThreeLightShadow;
  };

  export type ThreeCamera = ThreeObject & {
    aspect?: number;
    fov: number;
    lookAt(x: number, y: number, z: number): void;
    updateProjectionMatrix(): void;
    zoom: number;
  };

  export type ThreeRenderTarget = {
    width: number;
    height: number;
    dispose(): void;
  };

  export type ThreeRenderer = {
    autoClear?: boolean;
    capabilities: { getMaxAnisotropy(): number; isWebGL2?: boolean };
    extensions?: { get(name:string): unknown };
    clear(color?: boolean, depth?: boolean, stencil?: boolean): void;
    dispose(): void;
    getContext?: () => { finish?: () => void; flush?: () => void } | null;
    outputEncoding: number;
    render(scene: ThreeObject, camera: ThreeCamera): void;
    setClearColor(color: number, alpha?: number): void;
    setPixelRatio(pixelRatio: number): void;
    setRenderTarget(target: ThreeRenderTarget | null): void;
    readRenderTargetPixels(target: ThreeRenderTarget, x: number, y: number, width: number, height: number, pixels: Uint8Array): void;
    setScissor(x: number, y: number, width: number, height: number): void;
    setScissorTest(enabled: boolean): void;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    setViewport(x: number, y: number, width: number, height: number): void;
    shadowMap: { enabled: boolean; type: number };
  };

  export type ThreeGeometry = {
    computeBoundingBox?(): void;
    computeVertexNormals(): void;
    dispose(): void;
  };

  export type ThreeMaterial = {
    map?: ThreeTexture;
    dispose(): void;
    opacity?: number;
    onBeforeCompile?: (shader:{vertexShader:string;fragmentShader:string;uniforms:Record<string,{value:unknown}>})=>void;
    visible?: boolean;
  };

  type ThreeShape = {
    holes: ThreeShape[];
    lineTo(x: number, y: number): void;
    moveTo(x: number, y: number): void;
  };

  type ThreeMaterialOptions = {
    color?: number;
    depthTest?: boolean;
    depthWrite?: boolean;
    emissive?: number;
    map?: ThreeTexture;
    metalness?: number;
    opacity?: number;
    roughness?: number;
    side?: number;
    transparent?: boolean;
    vertexColors?: number;
  };

  export type ThreeNamespace = {
    Vector2:new(x:number,y:number)=>{x:number;y:number};
    ShapeUtils: { triangulateShape(contour:{x:number;y:number}[],holes:{x:number;y:number}[][]):number[][] };
    DataTexture: new(data:Uint8Array,width:number,height:number,format:number)=>ThreeTexture;
    RGBFormat:number;
    RGBAFormat:number;
    PlaneBufferGeometry: new (width: number, height: number) => ThreeGeometry;
    LinearFilter: number;
    LinearMipMapLinearFilter: number;
    AmbientLight: new (color: number, intensity?: number) => ThreeObject;
    BoxGeometry: new (width: number, height: number, depth: number) => ThreeGeometry;
    Box3: new () => ThreeBox3;
    BufferAttribute: new (array: ArrayLike<number>, itemSize: number) => ThreeBufferAttribute;
    BufferGeometry: new () => ThreeBufferGeometry;
    InstancedBufferGeometry?: new () => ThreeBufferGeometry;
    InstancedBufferAttribute?: new (array:Float32Array,itemSize:number) => ThreeBufferAttribute;
    CanvasTexture: new (canvas: unknown) => ThreeTexture;
    DirectionalLight: new (color: number, intensity?: number) => ThreeDirectionalLight;
    DoubleSide: number;
    EdgesGeometry: new (geometry: ThreeGeometry) => ThreeGeometry;
    FrontSide: number;
    Group: new () => ThreeObject;
    HemisphereLight: new (
      skyColor: number,
      groundColor: number,
      intensity?: number,
    ) => ThreeObject;
    LineBasicMaterial: new (options?: ThreeMaterialOptions) => ThreeMaterial;
    LineSegments: new (geometry: ThreeGeometry, material: ThreeMaterial) => ThreeObject;
    Mesh: new (
      geometry: ThreeGeometry,
      material: ThreeMaterial | ThreeMaterial[],
    ) => ThreeObject;
    Matrix4: new () => ThreeMatrix4;
    MeshBasicMaterial: new (options?: ThreeMaterialOptions) => ThreeMaterial;
    MeshLambertMaterial: new (options?: ThreeMaterialOptions) => ThreeLambertMaterial;
    MeshStandardMaterial: new (options?: ThreeMaterialOptions) => ThreeStandardMaterial;
    OrthographicCamera: new (
      left: number,
      right: number,
      top: number,
      bottom: number,
      near: number,
      far: number,
    ) => ThreeCamera;
    PerspectiveCamera: new (
      fov: number,
      aspect: number,
      near: number,
      far: number,
    ) => ThreeCamera;
    PCFSoftShadowMap: number;
    Quaternion: new () => ThreeQuaternion;
    RepeatWrapping: number;
    Scene: new () => ThreeObject;
    Shape: new () => ThreeShape;
    ShapeGeometry: new (shape: ThreeShape) => ThreeGeometry;
    sRGBEncoding: number;
    TextureLoader: new () => ThreeTextureLoader;
    Vector3: new () => ThreeVector;
    WebGLRenderTarget: new (width: number, height: number) => ThreeRenderTarget;
    WebGLRenderer: new (options: {
      alpha?: boolean;
      antialias?: boolean;
      canvas: unknown;
      preserveDrawingBuffer?: boolean;
    }) => ThreeRenderer;
  };

  export function createScopedThreejs(canvas: unknown): ThreeNamespace;
}
