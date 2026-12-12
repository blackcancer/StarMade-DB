/** Internal IPC entry point for the read-only snapshot worker. */
process.once('disconnect',()=>process.exit(0));
let db;
process.on('message',async({task:[method,...args]})=>{
    try{
        if(method!=='select'&&method!=='fleetRoster')throw new Error('Unsupported request');
        const {StarMadeDB}=await import('../dist/sdk/StarMadeDB.js');
        db??=await StarMadeDB.open({starmadeDir:process.argv[2],worldName:'snapshot',poolProfile:'minimal',
            connection:{readOnly:true},logging:{level:'error',enableConsole:false,enableFile:false}});
        process.send({value:await db[method](...args)});
    }catch{process.send({failed:true});}
});
process.send({ready:true});
