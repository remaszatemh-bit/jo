import * as THREE from "./vendor/three.module.min.js";

const app=document.getElementById("carpetTourApp");
const photoStage=document.getElementById("carpetTourPhoto");
const cesiumContainer=document.getElementById("carpetTourCesium");
const photoImage=document.getElementById("carpetTourPhotoImage");
const photoCredit=document.getElementById("carpetTourPhotoCredit");
const loading=document.getElementById("carpetTourLoading");
const welcome=document.getElementById("carpetTourWelcome");
const map=document.getElementById("carpetTourMap");
const hud=document.getElementById("carpetTourHud");
const complete=document.getElementById("carpetTourComplete");
const details=document.getElementById("carpetTourDetails");

const governorates={maan:{name:"معان — البتراء",places:[
  {name:"البتراء — الخزنة",short:"الخزنة الحقيقية في قلب مدينة البتراء النبطية، منحوتة في الصخور الوردية.",
   full:"الخزنة معبد نبطي شهير في البتراء، حُفر في واجهة صخرية وردية ويُعد أحد أبرز رموز المدينة. الإحداثيات الثابتة المستخدمة للمحطة: 30.3285°N، 35.4444°E.",
   image:"assets/tour-scenes/petra-panorama.jpg",credit:"بانوراما واسعة حقيقية من أرشيف المشروع — ليست 360؛ لا توجد تغطية 360 موثقة متاحة",mode:"panorama",lon:35.4444,lat:30.3285,alt:980},
  {name:"البتراء الصغيرة — البيضا",short:"موقع نبطي حقيقي شمال البتراء يضم واجهات صخرية ومساحات أثرية.",
   full:"البتراء الصغيرة، المعروفة بالبيضا، موقع نبطي يقع شمال البتراء ويضم واجهات صخرية ومبانٍ ومقابر ومسرحاً صغيراً. الإحداثيات الثابتة المستخدمة للمحطة: 30.353°N، 35.462°E.",
   image:"صور المعالم والاكلات/معان/البتراء الصغيرة (البيضاء).jpg",credit:"صورة فوتوغرافية حقيقية من أرشيف الموقع الحالي",mode:"photo",lon:35.462,lat:30.353,alt:1050},
  {name:"قلعة معان التاريخية",short:"مبنى عثماني تاريخي في قلب معان مرتبط بمحطات الحجاج والتجارة.",
   full:"قلعة معان التاريخية، المعروفة بالسرايا، مبنى عثماني قديم في محافظة معان ارتبط بمحطات الحجاج ومسارات التجارة. الإحداثيات الثابتة المستخدمة للمحطة: 30.193°N، 35.734°E.",
   image:"صور المعالم والاكلات/معان/قلعة معان التاريخية (السرايا).webp",credit:"صورة فوتوغرافية حقيقية من أرشيف الموقع الحالي",mode:"photo",lon:35.734,lat:30.193,alt:1100}
]}};

let currentIndex=0,currentGovernorate="maan",viewer,carpetEntity,positionProperty,clockListener;
let personModel,personPosition,personKeffiyeh,personAgal;
let geographicMode=true,zoom=1,panX=0,panY=0,dragging=false,lastX=0,lastY=0;
let audioCtx,soundOn=false,ambientGain,lowQuality=false;
let sphereRenderer,sphereScene,sphereCamera,sphereMesh,sphereTexture,sphereUrl="";
let sphereYaw=0,spherePitch=0,spherePointer=false,sphereLastX=0,sphereLastY=0;
let sphereRendering=false;

function makeKeffiyehCanvas(){
  const c=document.createElement("canvas");c.width=c.height=1024;const ctx=c.getContext("2d");
  ctx.fillStyle="#aa1020";ctx.fillRect(0,0,1024,1024);
  ctx.globalAlpha=.22;
  for(let y=0;y<1024;y+=4){ctx.fillStyle=y%8===0?"#f4ead7":"#6d0711";ctx.fillRect(0,y,1024,1);}
  for(let x=0;x<1024;x+=4){ctx.fillStyle=x%8===0?"#f4ead7":"#6d0711";ctx.fillRect(x,0,1,1024);}
  ctx.globalAlpha=.85;ctx.strokeStyle="#f2e8d7";ctx.lineWidth=7;const step=64;
  for(let i=-1024;i<2048;i+=step){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i+1024,1024);ctx.stroke();ctx.beginPath();ctx.moveTo(i+1024,0);ctx.lineTo(i,1024);ctx.stroke();}
  ctx.globalAlpha=.55;ctx.strokeStyle="#d8cdbb";ctx.lineWidth=3;
  for(let y=0;y<1024;y+=step*2)for(let x=0;x<1024;x+=step*2){ctx.beginPath();ctx.moveTo(x+step,y);ctx.lineTo(x+step*2,y+step);ctx.lineTo(x+step,y+step*2);ctx.lineTo(x,y+step);ctx.closePath();ctx.stroke();}
  ctx.globalAlpha=.18;ctx.fillStyle="#fff";
  for(let y=0;y<1024;y+=7)for(let x=(y%14);x<1024;x+=14)ctx.fillRect(x,y,2,1);
  ctx.globalAlpha=.14;ctx.fillStyle="#4a050b";
  for(let y=3;y<1024;y+=9)for(let x=(y%18);x<1024;x+=18)ctx.fillRect(x,y,1,2);
  ctx.globalAlpha=1;
  return c.toDataURL("image/png");
}

function poseSitting(model){
  const nodes=model.sceneGraph?._runtimeNodes||[];
  [["mixamorig_RightUpLeg_058",1.45],["mixamorig_LeftUpLeg_062",1.45],["mixamorig_RightLeg_00",1.35],["mixamorig_LeftLeg_063",1.35]].forEach(([name,angle])=>{
    const node=nodes.find(n=>n.name===name);if(!node)return;
    const rotation=Cesium.Matrix4.fromRotationTranslation(Cesium.Matrix3.fromRotationX(angle),Cesium.Cartesian3.ZERO);
    node.transform=Cesium.Matrix4.multiply(node.transform,rotation,new Cesium.Matrix4());
  });
  window.cesiumTourViewer=viewer;
}

function updatePersonPosition(pos){
  if(!pos)return;personPosition=pos;
  if(personModel){const hpr=Cesium.HeadingPitchRoll.fromDegrees(-90,0,0);personModel.modelMatrix=Cesium.Transforms.headingPitchRollToFixedFrame(pos,hpr);}
  if(personKeffiyeh||personAgal){const enu=Cesium.Transforms.eastNorthUpToFixedFrame(pos);const head=Cesium.Matrix4.multiplyByPoint(enu,new Cesium.Cartesian3(0,0,1.72),new Cesium.Cartesian3());if(personKeffiyeh)personKeffiyeh.position=head;if(personAgal)personAgal.position=head;}
}

function createPersonAccessories(){
  const c=document.createElement("canvas");c.width=c.height=512;const ctx=c.getContext("2d");ctx.fillStyle="#b20f20";ctx.fillRect(0,0,512,512);ctx.strokeStyle="#f1e8d8";ctx.lineWidth=5;
  for(let i=-512;i<1024;i+=42){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i+512,512);ctx.stroke();ctx.beginPath();ctx.moveTo(i+512,0);ctx.lineTo(i,512);ctx.stroke();}
  const material=new Cesium.ImageMaterialProperty({image:c.toDataURL("image/png"),repeat:new Cesium.Cartesian2(1,1)});
  personKeffiyeh=viewer.entities.add({position:Cesium.Cartesian3.fromDegrees(35.4444,30.3285,1268),ellipsoid:{radii:new Cesium.Cartesian3(.24,.24,.24),material,outline:false}});
  personAgal=viewer.entities.add({position:Cesium.Cartesian3.fromDegrees(35.4444,30.3285,1268),polyline:{positions:new Cesium.CallbackProperty(()=>{if(!personPosition)return[];const enu=Cesium.Transforms.eastNorthUpToFixedFrame(personPosition);const positions=[];for(let i=0;i<40;i++){const a=i/40*Math.PI*2;positions.push(Cesium.Matrix4.multiplyByPoint(enu,new Cesium.Cartesian3(Math.cos(a)*.25,Math.sin(a)*.25,1.72),new Cesium.Cartesian3()));}return positions;},false),width:3,material:Cesium.Color.BLACK}});
}

async function loadPerson(){
  try{
    const pos=Cesium.Cartesian3.fromDegrees(35.4444,30.3285,1250);
    const hpr=Cesium.HeadingPitchRoll.fromDegrees(-90,0,0);
    const matrix=Cesium.Transforms.headingPitchRollToFixedFrame(pos,hpr);
    personModel=await Cesium.Model.fromGltfAsync({url:"rigged_t-pose_human_male_w_50_face_blendshapes.glb",modelMatrix:matrix,minimumPixelSize:64,maximumScale:1});
    await personModel.readyPromise;
    personModel.scale=.9;
    const nodes=personModel.sceneGraph?._runtimeNodes||[];
    nodes.forEach(node=>{const name=node.name||"";if(/Bracelet|Hair|Shoes/.test(name))node.show=false;});
    poseSitting(personModel);
    viewer.scene.primitives.add(personModel);
    window.cesiumTourPerson=personModel;
    createPersonAccessories();
    updatePersonPosition(pos);
    document.getElementById("carpetTourPersonNotice").textContent="النموذج الواقعي متاح — Mike Alger / CC BY 4.0. الثوب الأردني الحقيقي وملف الشماغ والعقال المنفصل غير متوفرين؛ الشماغ والعقال الحاليان إجرائيان.";
  }catch(error){
    console.error("تعذر تحميل نموذج الرجل الواقعي:",error);
    document.getElementById("carpetTourPersonNotice").textContent="تعذر تحميل نموذج الرجل الواقعي — تحقق من ملف GLB.";
  }
}

function createCarpetEntity(){
  const pos=Cesium.Cartesian3.fromDegrees(35.4444,30.3285,1250);
  positionProperty=new Cesium.SampledPositionProperty();
  positionProperty.forwardExtrapolationType=Cesium.ExtrapolationType.EXTRAPOLATE;
  positionProperty.backwardExtrapolationType=Cesium.ExtrapolationType.EXTRAPOLATE;
  positionProperty.addSample(Cesium.JulianDate.now(),pos);
  carpetEntity=new Cesium.Entity({
    position:positionProperty,
    orientation:new Cesium.VelocityOrientationProperty(positionProperty),
    box:new Cesium.BoxGraphics({
      dimensions:new Cesium.Cartesian3(8,5,.10),
      material:new Cesium.ImageMaterialProperty({image:makeKeffiyehCanvas(),repeat:new Cesium.Cartesian2(1,1)}),
      fill:true,
      outline:false
    }),
    plane:new Cesium.PlaneGraphics({
      plane:new Cesium.Plane(Cesium.Cartesian3.UNIT_Z,-.06),
      dimensions:new Cesium.Cartesian2(8,5),
      material:new Cesium.ImageMaterialProperty({image:makeKeffiyehCanvas(),repeat:new Cesium.Cartesian2(1,1)}),
      fill:true,
      outline:false
    })
  });
  viewer.entities.add(carpetEntity);
  const fringeMaterial=Cesium.Color.fromCssColorString("#f3eadb");
  const addTassel=(localA,localB)=>{
    const edge=new Cesium.Entity({polyline:new Cesium.PolylineGraphics({
      positions:new Cesium.CallbackProperty((time)=>{
        const p=positionProperty.getValue(time);
        const orientation=carpetEntity.orientation?.getValue(time);
        if(!p||!orientation)return[];
        const rotation=Cesium.Matrix3.fromQuaternion(orientation,new Cesium.Matrix3());
        const matrix=Cesium.Matrix4.fromRotationTranslation(rotation,p,new Cesium.Matrix4());
        const a=Cesium.Matrix4.multiplyByPoint(matrix,localA,new Cesium.Cartesian3());
        const b=Cesium.Matrix4.multiplyByPoint(matrix,localB,new Cesium.Cartesian3());
        return[a,b];
      },false),
      width:2.5,
      material:fringeMaterial
    })});
    viewer.entities.add(edge);
  };
  const addBorder=(localA,localB,material,width)=>{
    const edge=new Cesium.Entity({polyline:new Cesium.PolylineGraphics({
      positions:new Cesium.CallbackProperty((time)=>{
        const p=positionProperty.getValue(time);
        const orientation=carpetEntity.orientation?.getValue(time);
        if(!p||!orientation)return[];
        const rotation=Cesium.Matrix3.fromQuaternion(orientation,new Cesium.Matrix3());
        const matrix=Cesium.Matrix4.fromRotationTranslation(rotation,p,new Cesium.Matrix4());
        return[
          Cesium.Matrix4.multiplyByPoint(matrix,localA,new Cesium.Cartesian3()),
          Cesium.Matrix4.multiplyByPoint(matrix,localB,new Cesium.Cartesian3())
        ];
      },false),
      width,
      material
    })});
    viewer.entities.add(edge);
  };
  const white=Cesium.Color.fromCssColorString("#f3eadb");
  const red=Cesium.Color.fromCssColorString("#a20d1b");
  addBorder(new Cesium.Cartesian3(-4,-2.5,.07),new Cesium.Cartesian3(4,-2.5,.07),white,4);
  addBorder(new Cesium.Cartesian3(-4,2.5,.07),new Cesium.Cartesian3(4,2.5,.07),white,4);
  addBorder(new Cesium.Cartesian3(-4,-2.5,.07),new Cesium.Cartesian3(-4,2.5,.07),white,4);
  addBorder(new Cesium.Cartesian3(4,-2.5,.07),new Cesium.Cartesian3(4,2.5,.07),white,4);
  addBorder(new Cesium.Cartesian3(-3.9,-2.35,.075),new Cesium.Cartesian3(3.9,-2.35,.075),red,2);
  addBorder(new Cesium.Cartesian3(-3.9,2.35,.075),new Cesium.Cartesian3(3.9,2.35,.075),red,2);
  addBorder(new Cesium.Cartesian3(-3.9,-2.35,.075),new Cesium.Cartesian3(-3.9,2.35,.075),red,2);
  addBorder(new Cesium.Cartesian3(3.9,-2.35,.075),new Cesium.Cartesian3(3.9,2.35,.075),red,2);
  for(let i=0;i<12;i++){
    const x=-3.75+i*.681818;
    addTassel(new Cesium.Cartesian3(x,2.5,.08),new Cesium.Cartesian3(x,2.86,-.26));
    addTassel(new Cesium.Cartesian3(x,-2.5,.08),new Cesium.Cartesian3(x,-2.86,-.26));
  }

  function initSphere360(url){
    const canvas=document.getElementById("carpetTourCanvas");
    if(!sphereRenderer){
      sphereRenderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false});
      sphereRenderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
      sphereScene=new THREE.Scene();
      sphereCamera=new THREE.PerspectiveCamera(75,1,.1,1000);
      sphereCamera.position.set(0,0,.01);
      sphereMesh=new THREE.Mesh(new THREE.SphereGeometry(500,60,40),new THREE.MeshBasicMaterial({side:THREE.BackSide}));
      sphereScene.add(sphereMesh);
    }
    if(sphereUrl===url&&sphereTexture)return;
    sphereUrl=url;
    photoCredit.textContent="جاري تحميل صورة 360 حقيقية…";
    new THREE.TextureLoader().load(url,(texture)=>{
      texture.colorSpace=THREE.SRGBColorSpace;
      texture.anisotropy=sphereRenderer.capabilities.getMaxAnisotropy();
      if(sphereTexture)sphereTexture.dispose();
      sphereTexture=texture;
      sphereMesh.material.map=texture;
      sphereMesh.material.needsUpdate=true;
      photoCredit.textContent="صورة 360 حقيقية — equirectangular";
    },undefined,(error)=>{
      console.error("تعذر تحميل صورة 360:",error);
      photoCredit.textContent="تعذر تحميل صورة 360 حقيقية — تحقق من الملف.";
    });
  }

  function renderSphere360(){
    if(!sphereRenderer||sphereRendering)return;
    sphereRendering=true;
    const loop=()=>{
      if(!sphereRenderer||document.getElementById("carpetTourCanvas").style.display==="none"){sphereRendering=false;return;}
      const canvas=sphereRenderer.domElement;
      const width=canvas.clientWidth,height=canvas.clientHeight;
      if(canvas.width!==width||canvas.height!==height){sphereRenderer.setSize(width,height,false);sphereCamera.aspect=width/height;sphereCamera.updateProjectionMatrix();}
      sphereCamera.rotation.set(spherePitch,sphereYaw,0,"YXZ");
      sphereRenderer.render(sphereScene,sphereCamera);
      requestAnimationFrame(loop);
    };
    loop();
  }
  for(let i=0;i<12;i++){
    const y=-2.25+i*.409091;
    addTassel(new Cesium.Cartesian3(-4,y,.08),new Cesium.Cartesian3(-4.36,y,-.26));
    addTassel(new Cesium.Cartesian3(4,y,.08),new Cesium.Cartesian3(4.36,y,-.26));
  }
}

async function configureTerrain(){
  if(!window.CESIUM_ION_TOKEN){
    try{
      const response=await fetch("/api/cesium-config");
      if(response.ok){const data=await response.json();if(data.token)window.CESIUM_ION_TOKEN=data.token;}
    }catch(error){console.warn("تعذر قراءة إعداد Cesium ion:",error);}
  }
  if(!window.CESIUM_ION_TOKEN){document.getElementById("carpetTourHint").textContent="تضاريس ellipsoid — أضف CESIUM_ION_TOKEN في بيئة الخادم لتضاريس World Terrain";return;}
  Cesium.Ion.defaultAccessToken=window.CESIUM_ION_TOKEN;
  try{viewer.terrainProvider=await Cesium.Terrain.fromWorldTerrain({requestVertexNormals:true,requestWaterMask:true});document.getElementById("carpetTourHint").textContent="تضاريس Cesium World Terrain حقيقية · الخريطة OSM";}
  catch(error){console.error("تعذر تحميل تضاريس Cesium World Terrain:",error);document.getElementById("carpetTourHint").textContent="تضاريس ellipsoid — يلزم Cesium ion token لتضاريس العالم";}
}

function initGeographic(){
  if(!window.Cesium){loading.innerHTML="<strong>تعذر تحميل CesiumJS.</strong><span>جرّب اتصالاً جديداً أو تحقق من ملف Cesium المحلي.</span>";return;}
  viewer=new Cesium.Viewer("carpetTourCesium",{
    terrainProvider:new Cesium.EllipsoidTerrainProvider(),
    baseLayer:false,
    baseLayerPicker:false,geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
    animation:false,timeline:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,shouldAnimate:true
  });
  viewer.imageryLayers.removeAll();
  viewer.imageryLayers.addImageryProvider(new Cesium.OpenStreetMapImageryProvider({url:"https://tile.openstreetmap.org/"}));
  viewer.scene.globe.enableLighting=true;
  viewer.scene.screenSpaceCameraController.enableRotate=true;
  viewer.scene.screenSpaceCameraController.enableTilt=true;
  viewer.scene.screenSpaceCameraController.enableZoom=true;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance=150;
  viewer.scene.screenSpaceCameraController.maximumZoomDistance=120000;
  viewer.resolutionScale=1;
  viewer._cesiumWidget.creditContainer.style.display="none";
  createCarpetEntity();
  window.cesiumTourCarpet=carpetEntity;
  loadPerson();
  configureTerrain();
  flyToPlace(governorates[currentGovernorate].places[0],0);
  setTimeout(()=>{loading.style.opacity="0";setTimeout(()=>loading.hidden=true,350);},500);
}

function flyToPlace(place,duration=3){
  if(!viewer)return;
  viewer.camera.flyTo({destination:Cesium.Cartesian3.fromDegrees(place.lon,place.lat,place.alt+500),orientation:{heading:Cesium.Math.toRadians(-25),pitch:Cesium.Math.toRadians(-35),roll:0},duration});
}

function showGeographic(){
  geographicMode=true;cesiumContainer.style.display="block";photoImage.style.display="none";photoCredit.textContent="خريطة جغرافية OSM — إحداثيات المعالم الثابتة";
  const canvas=document.getElementById("carpetTourCanvas");canvas.style.display="none";canvas.style.pointerEvents="none";
  flyToPlace(governorates[currentGovernorate].places[currentIndex],2);
  document.getElementById("carpetTourHint").textContent="اسحب لتدوير الخريطة · عجلة الفأرة للتكبير";
}

function showPhoto(){
  geographicMode=false;cesiumContainer.style.display="none";photoImage.style.display="block";
  const p=governorates[currentGovernorate].places[currentIndex];
  const canvas=document.getElementById("carpetTourCanvas");
  if(p.mode==="sphere360"){
    photoImage.style.display="none";canvas.style.display="block";canvas.style.pointerEvents="auto";canvas.style.zIndex="3";
    initSphere360(p.image);renderSphere360();
    document.getElementById("carpetTourHint").textContent="اسحب لتحريك الكاميرا · عجلة الفأرة للتكبير";
    return;
  }
  canvas.style.display="none";canvas.style.pointerEvents="none";
  photoImage.onload=()=>{zoom=p.mode==="panorama"?1:1.15;panX=0;panY=0;updatePhoto();};
  photoImage.src=p.image;photoImage.alt=p.name;photoCredit.textContent=p.credit;
  document.getElementById("carpetTourHint").textContent=p.mode==="panorama"?"بانوراما حقيقية واسعة — ليست 360 · السحب والتكبير متاح":"صورة فوتوغرافية حقيقية · السحب والتكبير محدودان";
}

function updatePhoto(){const maxX=photoStage.clientWidth*.34*zoom,maxY=photoStage.clientHeight*.28*zoom;panX=Math.max(-maxX,Math.min(maxX,panX));panY=Math.max(-maxY,Math.min(maxY,panY));photoImage.style.transform=`translate(calc(-50% + ${panX}px), calc(-50% + ${panY}px)) scale(${zoom})`;}

function setSceneForIndex(showPhotoAfter=true){
  const p=governorates[currentGovernorate].places[currentIndex];
  document.getElementById("carpetTourInfoImage").src=p.image;
  document.getElementById("carpetTourInfoTitle").textContent=p.name;
  document.getElementById("carpetTourInfoText").textContent=p.short;
  document.getElementById("carpetTourDetailsTitle").textContent=p.name;
  document.getElementById("carpetTourDetailsText").textContent=p.full;
  document.getElementById("carpetTourCurrent").textContent=currentIndex+1;
  document.querySelectorAll(".carpet-tour-landmark").forEach((b,i)=>b.classList.toggle("active",i===currentIndex));
  if(showPhotoAfter)showPhoto();
}

function flyCarpet(from,to){
  if(!viewer||!positionProperty)return;
  const start=Cesium.Cartesian3.fromDegrees(from.lon,from.lat,from.alt+300);
  const end=Cesium.Cartesian3.fromDegrees(to.lon,to.lat,to.alt+300);
  const mid=Cesium.Cartesian3.fromDegrees((from.lon+to.lon)/2,(from.lat+to.lat)/2,6500);
  const now=Cesium.JulianDate.now();
  const stop=Cesium.JulianDate.addSeconds(now,5,new Cesium.JulianDate());
  const midTime=Cesium.JulianDate.addSeconds(now,2.5,new Cesium.JulianDate());
  positionProperty=new Cesium.SampledPositionProperty();
  positionProperty.setInterpolationOptions({interpolationDegree:2,interpolationAlgorithm:Cesium.LagrangePolynomialApproximation});
  positionProperty.addSample(now,start);positionProperty.addSample(midTime,mid);positionProperty.addSample(stop,end);
  carpetEntity.position=positionProperty;carpetEntity.orientation=new Cesium.VelocityOrientationProperty(positionProperty);
  viewer.clock.startTime=now;viewer.clock.stopTime=stop;viewer.clock.currentTime=now;viewer.clock.clockRange=Cesium.ClockRange.CLAMPED;viewer.clock.clockStep=Cesium.ClockStep.TICK_DEPENDENT;viewer.clock.shouldAnimate=true;
  if(clockListener)clockListener();
  clockListener=viewer.clock.onTick.addEventListener(()=>{const currentPos=positionProperty.getValue(viewer.clock.currentTime);updatePersonPosition(currentPos);if(Cesium.JulianDate.greaterThanOrEquals(viewer.clock.currentTime,stop)){if(clockListener)clockListener();clockListener=null;viewer.clock.shouldAnimate=false;setSceneForIndex();}});
  viewer.camera.flyTo({destination:Cesium.Cartesian3.fromDegrees(to.lon,to.lat,to.alt+9000),orientation:{heading:Cesium.Math.toRadians(-25),pitch:Cesium.Math.toRadians(-35),roll:0},duration:5});
}

function goTo(index){
  const len=governorates[currentGovernorate].places.length;
  if(index<0)index=len-1;if(index>=len){if(currentIndex===len-1){complete.hidden=false;return;}index=0;}
  const from=governorates[currentGovernorate].places[currentIndex];
  currentIndex=index;
  const to=governorates[currentGovernorate].places[currentIndex];
  showGeographic();flyCarpet(from,to);
}

function renderLandmarks(){const list=document.getElementById("carpetTourLandmarkList");list.innerHTML="";governorates[currentGovernorate].places.forEach((p,i)=>{const b=document.createElement("button");b.type="button";b.className="carpet-tour-landmark"+(i===0?" active":"");b.innerHTML=`<img src="${p.image}" alt=""><span>${p.name}</span>`;b.onclick=()=>goTo(i);list.appendChild(b);});}
function selectGovernorate(id){if(id!=="maan")return;currentGovernorate=id;currentIndex=0;map.hidden=true;hud.hidden=false;document.getElementById("carpetTourTotal").textContent=governorates[id].places.length;renderLandmarks();showGeographic();setSceneForIndex(false);setTimeout(showPhoto,2500);}

photoStage.addEventListener("pointerdown",e=>{if(geographicMode)return;dragging=true;lastX=e.clientX;lastY=e.clientY;photoStage.classList.add("dragging");photoStage.setPointerCapture(e.pointerId);});
photoStage.addEventListener("pointermove",e=>{if(geographicMode||!dragging)return;panX+=e.clientX-lastX;panY+=e.clientY-lastY;lastX=e.clientX;lastY=e.clientY;updatePhoto();});
photoStage.addEventListener("pointerup",()=>{dragging=false;photoStage.classList.remove("dragging");});
photoStage.addEventListener("wheel",e=>{if(geographicMode)return;e.preventDefault();zoom=Math.max(1,Math.min(3.6,zoom*(e.deltaY>0?.9:1.1)));updatePhoto();},{passive:false});

document.getElementById("carpetTourStart").onclick=()=>{welcome.hidden=true;map.hidden=false;};
document.querySelectorAll(".governorate-pin").forEach(b=>b.onclick=()=>selectGovernorate(b.dataset.governorate));
document.getElementById("carpetTourPrev").onclick=()=>goTo(currentIndex-1);
document.getElementById("carpetTourNext").onclick=()=>goTo(currentIndex+1);
document.getElementById("carpetTourMore").onclick=()=>{const p=governorates[currentGovernorate].places[currentIndex];document.getElementById("carpetTourDetailsTitle").textContent=p.name;document.getElementById("carpetTourDetailsText").textContent=p.full;details.hidden=false;};
document.getElementById("carpetTourCloseDetails").onclick=()=>details.hidden=true;
document.getElementById("carpetTourMapButton").onclick=showGeographic;
document.getElementById("carpetTourSound").onclick=()=>{soundOn=!soundOn;if(!audioCtx){audioCtx=new (window.AudioContext||window.webkitAudioContext)();ambientGain=audioCtx.createGain();ambientGain.gain.value=.018;ambientGain.connect(audioCtx.destination);const osc=audioCtx.createOscillator();osc.frequency.value=92;osc.connect(ambientGain);osc.start();}ambientGain.gain.setTargetAtTime(soundOn?.018:0,audioCtx.currentTime,.08);document.getElementById("carpetTourSound").innerHTML=`<i data-lucide="${soundOn?"volume-2":"volume-x"}"></i>`;if(window.lucide)lucide.createIcons();};
document.getElementById("carpetTourQuality").onclick=()=>{lowQuality=!lowQuality;if(viewer)viewer.resolutionScale=lowQuality?.65:1;document.getElementById("carpetTourQuality").style.background=lowQuality?"rgba(212,175,55,.42)":"rgba(7,16,26,.56)";};
document.getElementById("carpetTourFullscreen").onclick=()=>{if(!document.fullscreenElement)app.requestFullscreen?.();else document.exitFullscreen?.();};
document.getElementById("carpetTourCapture").onclick=()=>{const out=document.createElement("canvas");out.width=photoStage.clientWidth;out.height=photoStage.clientHeight;const c=out.getContext("2d");if(geographicMode&&viewer)c.drawImage(viewer.scene.canvas,0,0,out.width,out.height);else if(governorates[currentGovernorate].places[currentIndex].mode==="sphere360"&&sphereRenderer)c.drawImage(sphereRenderer.domElement,0,0,out.width,out.height);else c.drawImage(photoImage,0,0,out.width,out.height);const a=document.createElement("a");a.download=`من-هون-انا-${governorates[currentGovernorate].places[currentIndex].name}.png`;a.href=out.toDataURL("image/png");a.click();};
document.getElementById("carpetTourChooseOther").onclick=()=>{complete.hidden=true;map.hidden=false;hud.hidden=true;};
window.addEventListener("resize",()=>{if(viewer)viewer.resize();updatePhoto();});
const sphereCanvas=document.getElementById("carpetTourCanvas");
sphereCanvas.addEventListener("pointerdown",e=>{spherePointer=true;sphereLastX=e.clientX;sphereLastY=e.clientY;sphereCanvas.setPointerCapture(e.pointerId);});
sphereCanvas.addEventListener("pointermove",e=>{if(!spherePointer)return;sphereYaw-=((e.clientX-sphereLastX)*.004);spherePitch-=((e.clientY-sphereLastY)*.004);spherePitch=Math.max(-1.45,Math.min(1.45,spherePitch));sphereLastX=e.clientX;sphereLastY=e.clientY;});
sphereCanvas.addEventListener("pointerup",()=>spherePointer=false);
sphereCanvas.addEventListener("wheel",e=>{if(!sphereCamera)return;e.preventDefault();sphereCamera.fov=Math.max(45,Math.min(90,sphereCamera.fov+(e.deltaY>0?4:-4)));sphereCamera.updateProjectionMatrix();},{passive:false});
let initialized=false;
window.initCarpetTour=()=>{if(initialized)return;initialized=true;initGeographic();};
