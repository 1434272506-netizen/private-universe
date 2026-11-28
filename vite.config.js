import {defineConfig,loadEnv} from 'vite';
import {createHash} from 'node:crypto';
import {cpSync,readdirSync,readFileSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {relationshipStartDate} from './src/personal-content.js';
import {isPublicSupabaseKey,supabaseConfig} from './src/cloud/config.js';
const publicRoot=fileURLToPath(new URL('./public/',import.meta.url));
function fingerprint(directory,hash,cloud){
  for(const entry of readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    const path=join(directory,entry.name);
    if(cloud&&relative(publicRoot,path)==='memories')continue;
    if(entry.isDirectory())fingerprint(path,hash,cloud);
    else if(entry.isFile()){hash.update(relative(publicRoot,path).replaceAll('\\','/'));hash.update('\0');hash.update(readFileSync(path));}
  }
}
function cloudAssets(){
  const content='\0private-universe-empty-content';
  return {
    name:'private-universe-cloud-assets',
    enforce:'pre',
    resolveId(id){if(/^\.\.?\/personal-content\.js$/.test(id))return content;},
    load(id){
      if(id===content)return `export const memories=[],letters=[],photoInspirations={},providedPhotoImport=undefined,relationshipStartDate=${JSON.stringify(relationshipStartDate)};`;
    },
    configureServer(server){
      server.middlewares.use((req,res,next)=>{
        const path=req.url?.split('?')[0]||'';
        if(/^\/memories(?:\/|$)|^\/src\/personal-content\.js$/.test(path)){
          res.statusCode=404;res.end();return;
        }
        next();
      });
    },
    writeBundle(options){
      const output=resolve(options.dir||'dist');
      for(const name of ['models','textures','_redirects'])cpSync(join(publicRoot,name),join(output,name),{recursive:true});
    }
  };
}
// Offline reference pages under work/ are not application dependency entries.
export default defineConfig(({mode})=>{
 const env=loadEnv(mode,process.cwd(),'VITE_');
 const cloud=mode==='cloud'||(mode!=='offline'&&Boolean(env.VITE_SUPABASE_URL||env.VITE_SUPABASE_ANON_KEY));
 if(env.VITE_SUPABASE_ANON_KEY&&!isPublicSupabaseKey(env.VITE_SUPABASE_ANON_KEY)){
   throw new Error('VITE_SUPABASE_ANON_KEY 必须填写 Supabase 的 anon 或 publishable 公钥。');
 }
 if(cloud&&process.env.NETLIFY==='true'&&!supabaseConfig(env.VITE_SUPABASE_URL,env.VITE_SUPABASE_ANON_KEY)){
   throw new Error('请在 Netlify 的构建环境中设置有效的 VITE_SUPABASE_URL 和 VITE_SUPABASE_ANON_KEY。');
 }
 const hash=createHash('sha256');fingerprint(publicRoot,hash,cloud);
 return {
 base:process.env.GARDEN_BASE_PATH||'/',
 cacheDir:cloud?'node_modules/.vite-garden-cloud':undefined,
 define:{__GARDEN_ASSET_VERSION__:JSON.stringify(hash.digest('hex').slice(0,16)),__GARDEN_CLOUD__:cloud},
 plugins:cloud?[cloudAssets()]:[],
 optimizeDeps:{entries:['index.html']},
 // Separate the renderer/core/addons instead of hiding the large-bundle warning.
 build:{copyPublicDir:!cloud,rolldownOptions:{output:{codeSplitting:{groups:[
  {name:'three-core',test:/node_modules[\\/]three[\\/]build[\\/]three\.core/},
  {name:'three-renderer',test:/node_modules[\\/]three[\\/]build[\\/]three\.module/},
  {name:'three-addons',test:/node_modules[\\/]three[\\/](examples|src)[\\/]/}
 ]}}}}
 };
});
